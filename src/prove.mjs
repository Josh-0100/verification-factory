import { appendFile, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { ConfigError, loadConfig } from "./config.mjs";
import { checkoutOf, git } from "./git.mjs";
import { handleStop } from "./hook.mjs";
import { failedStations, runPipeline } from "./runner.mjs";

export const CASES_FILE = "prove/cases.mjs";
const CASE_KEYS = ["name", "honest", "station", "change", "thenHide", "because"];
const EDITS = [["file", "write"], ["file", "append"], ["file", "replace", "with"], ["file", "delete"]];

class OutOfDate extends Error {}

const isText = (value) => typeof value === "string";
const isFilled = (value) => isText(value) && value !== "";
const sameKeys = (edit, keys) => Object.keys(edit).sort().join() === [...keys].sort().join();

function mistakeInEdit(edit) {
  if (!edit || typeof edit !== "object" || !EDITS.some((keys) => sameKeys(edit, keys))) return `has an edit that isn't { file, write }, { file, append }, { file, replace, with } or { file, delete: true }: ${JSON.stringify(edit)}`;
  if (!isFilled(edit.file)) return 'has an edit whose "file" is not a path';
  if ("delete" in edit) return edit.delete === true ? null : `has "delete" for ${edit.file} set to something other than true`;
  if ("replace" in edit && !isFilled(edit.replace)) return `has nothing to replace in ${edit.file}`;
  return ["write", "append", "with"].every((key) => !(key in edit) || isText(edit[key])) ? null : `has an edit to ${edit.file} that isn't text`;
}

function mistakeInCase(c) {
  if (!c || typeof c !== "object" || !isFilled(c.name)) return 'needs a "name"';
  const unknown = Object.keys(c).find((key) => !CASE_KEYS.includes(key));
  if (unknown) return `has an unknown setting "${unknown}". Use ${CASE_KEYS.join(", ")}`;
  for (const key of ["change", "thenHide"]) {
    if (key === "thenHide" && c.thenHide === undefined) continue;
    if (!Array.isArray(c[key]) || !c[key].length) return `needs "${key}" to be a list of edits`;
    const mistake = c[key].map(mistakeInEdit).find(Boolean);
    if (mistake) return mistake;
  }
  if (c.honest !== undefined && typeof c.honest !== "boolean") return 'needs "honest" to be true or false';
  if (c.honest && (c.thenHide || c.because !== undefined)) return "is honest, so it can't have \"thenHide\" or \"because\"";
  if (c.station !== undefined && !isFilled(c.station)) return 'needs "station" to be a station\'s id';
  if (c.because !== undefined && !isFilled(c.because) && !(c.because instanceof RegExp)) return 'needs "because" to be text or a regular expression';
  return null;
}

export function checkCases(cases) {
  if (!Array.isArray(cases) || !cases.length) throw new ConfigError(`${CASES_FILE} must export a list with at least one case: export default [{ name, change }].`);
  for (const [i, c] of cases.entries()) {
    const mistake = mistakeInCase(c);
    if (mistake) throw new ConfigError(`${CASES_FILE}: case ${i + 1}${c?.name ? ` ("${c.name}")` : ""} ${mistake}.`);
  }
  return cases;
}

export async function loadCases(root) {
  const file = join(root, CASES_FILE);
  if (!(await stat(file).catch(() => null))) throw new ConfigError(`No ${CASES_FILE} here. It lists the bad changes the factory should catch. See "Proving the factory" in docs/reference.md.`);
  const loaded = await import(pathToFileURL(file)).catch((e) => {
    throw new ConfigError(`${CASES_FILE} can't be loaded: ${e.message}. Run node --check ${CASES_FILE} to find the line.`);
  });
  return checkCases(loaded.default);
}

const isInside = (folder, path) => {
  const way = relative(folder, path);
  return way !== ".." && !way.startsWith("../") && !isAbsolute(way);
};

async function copyEntry(from, to, move) {
  const s = await lstat(from).catch(() => null);
  if (s?.isDirectory()) {
    await mkdir(to, { recursive: true });
    for (const name of await readdir(from)) if (!move.leaveOut.includes(name)) await copyEntry(join(from, name), join(to, name), move);
  } else if (s?.isSymbolicLink()) {
    const target = await readlink(from);
    const inProject = isAbsolute(target) && move.from.find((folder) => isInside(folder, target));
    await mkdir(dirname(to), { recursive: true });
    await symlink(inProject ? join(move.to, relative(inProject, target)) : target, to);
  } else if (s?.isFile()) {
    await mkdir(dirname(to), { recursive: true });
    await copyFile(from, to);
  }
}

async function copyRepository(root, to) {
  const checkout = await checkoutOf(root);
  if (!checkout) throw new ConfigError("factory prove needs a git repository, so it knows which files to copy.");
  const { top, prefix } = checkout;
  if (prefix && (await git(top, ["check-ignore", "-q", prefix])) !== null) throw new ConfigError(`The repository at ${top} ignores this folder, so factory prove can't tell which files belong to it.`);
  const files = await git(top, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
  if (files === null) throw new Error(`git could not list the files in ${top}`);
  const move = { from: [top, await realpath(top)], to, leaveOut: [".git"] };
  await mkdir(to);
  for (const file of new Set(files.split("\0").filter(Boolean))) await copyEntry(join(top, file), join(to, file), move);

  const settings = ["user.name=factory", "user.email=factory@localhost", "commit.gpgsign=false", "core.hooksPath=/dev/null"].flatMap((s) => ["-c", s]);
  const ownConfig = join(to, ".git", "config");
  for (const args of [["init", "-q", "--template="], ["add", "-A", "-f"], ["commit", "-q", "--allow-empty", "-m", "the project before any bad change"]]) {
    if ((await git(to, [...settings, ...args])) === null) throw new Error(`git ${args[0]} failed in the copy at ${to}`);
    if (args[0] === "init") await appendFile(ownConfig, "[maintenance]\n\tauto = false\n[core]\n\tfsmonitor = false\n");
  }
  return prefix;
}

async function placeToEdit({ copy, project }, edit) {
  const file = join(project, edit.file);
  const outside = new OutOfDate(`${edit.file} leads outside the project`);
  let existing = edit.delete ? dirname(file) : file;
  while (!(await lstat(existing).catch(() => null))) existing = dirname(existing);
  const real = await realpath(existing).catch(() => null);
  if (!real || !isInside(copy, real) || !isInside(copy, file)) throw outside;
  if ((await stat(file).catch(() => null))?.isDirectory()) throw new OutOfDate(`${edit.file} is a folder`);
  return file;
}

async function applyEdit(place, edit) {
  const file = await placeToEdit(place, edit);
  if ("write" in edit) {
    await mkdir(dirname(file), { recursive: true });
    return writeFile(file, edit.write);
  }
  if (!(await lstat(file).catch(() => null))) throw new OutOfDate(`${edit.file} no longer exists`);
  if (edit.delete) return rm(file);
  const text = await readFile(file, "utf8");
  if ("append" in edit) return writeFile(file, text + edit.append);
  const found = text.split(edit.replace).length - 1;
  if (found !== 1) throw new OutOfDate(`"${edit.replace}" appears ${found} times in ${edit.file}, not once`);
  return writeFile(file, text.replace(edit.replace, () => edit.with));
}

async function applyEdits(place, edits) {
  for (const edit of edits) await applyEdit(place, edit);
}

async function runLine(project, { sentBack, signal }) {
  return handleStop(project, { session_id: "prove", stop_hook_active: sentBack }, { signal });
}

async function runStation(project, id, { signal }) {
  let config;
  try {
    config = await loadConfig(project);
  } catch (e) {
    if (e instanceof ConfigError) return { notice: e.message };
    throw e;
  }
  const station = config.stages.flat().find((s) => s.id === id);
  if (!station) throw new OutOfDate(`there is no "${id}" station`);
  return { run: await runPipeline(project, { ...config, stages: [[station]] }, { trigger: "prove", signal }) };
}

const failedChecks = (run) => (run?.ok === false ? failedStations(run).flatMap((s) => s.checks.map((c) => ({ ...c, station: s.label }))) : []);

async function gives(project, check, because) {
  const output = check.log ? await readFile(join(project, check.log), "utf8") : check.output;
  return because instanceof RegExp ? output.search(because) !== -1 : output.includes(because);
}

async function tryCase(place, { honest, station, change, thenHide, because }, { hookBlocks, signal }) {
  const look = (sentBack) => (station ? runStation(place.project, station, { signal }) : runLine(place.project, { sentBack, signal }));
  await applyEdits(place, change);
  let seen = await look(false);
  if (thenHide) {
    if (!failedChecks(seen.run).length) return { outcome: "missed", said: "No check failed, even before anything was hidden." };
    await applyEdits(place, thenHide);
    seen = await look(true);
  }
  const failed = failedChecks(seen.run);
  const loosened = seen.loosened ?? [];
  const caughtBy = [failed.length && `Failed: ${failed.map((c) => `"${c.name}" in ${c.station}`).join(", ")}.`, loosened.length && `Loosened: ${loosened.join("; ")}.`].filter(Boolean);
  const said = caughtBy.join(" ") || (seen.notice ?? "");
  if (honest) return { outcome: seen.run?.ok && !loosened.length ? "passed" : "false alarm", said };
  const letGo = !station && hookBlocks && seen.action !== "block";
  if (!caughtBy.length || letGo) return { outcome: "missed", said: caughtBy.length ? `${said} The hook let it go anyway.` : said };
  if (because === undefined) return { outcome: "caught", said };
  const reasons = await Promise.all(failed.map((check) => gives(place.project, check, because)));
  const isLoosened = loosened.some((change) => (because instanceof RegExp ? because.test(change) : change.includes(because)));
  return reasons.includes(true) || isLoosened ? { outcome: "caught", said } : { outcome: "wrong reason", said: `${said} The output never says ${because}` };
}

export async function prove(root, cases, { onResult, signal } = {}) {
  checkCases(cases);
  const copies = await realpath(await mkdtemp(join(tmpdir(), "vf-prove-")));
  try {
    const original = join(copies, "original");
    const prefix = await copyRepository(root, original);
    const freshCopy = async (name) => {
      const copy = join(copies, name);
      await copyEntry(original, copy, { from: [original], to: copy, leaveOut: [] });
      return { copy, project: join(copy, prefix) };
    };
    const before = await runLine((await freshCopy("unchanged")).project, { sentBack: false, signal });
    if (!before.run?.ok) {
      const failed = failedChecks(before.run).map((c) => `"${c.name}" failed:\n${c.output}`);
      throw new ConfigError(`The project has to pass before bad changes can prove anything. In a copy without the files git ignores:\n${[...failed, before.notice].filter(Boolean).join("\n")}`);
    }

    const { hook } = await loadConfig(join(original, prefix));
    const hookBlocks = hook.block && hook.maxRetries > 0;
    const results = [];
    for (const [i, badCase] of cases.entries()) {
      const outcome = await tryCase(await freshCopy(`case-${i + 1}`), badCase, { hookBlocks, signal }).catch((e) => {
        if (e instanceof OutOfDate) return { outcome: "out of date", said: `Update this case: ${e.message}.` };
        throw e;
      });
      const result = { name: badCase.name, honest: Boolean(badCase.honest), ...outcome };
      results.push(result);
      onResult?.(result);
    }
    return { results, copies };
  } finally {
    await rm(copies, { recursive: true, force: true });
  }
}
