import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { thisMachinesFactory } from "./self.mjs";
import { keepOutOfGit } from "./gitignore.mjs";
import { ConfigError, loadConfig } from "./config.mjs";
import { fingerprint, git } from "./fingerprint.mjs";
import { readBlocks, readState, writeBlocks, writeState } from "./store.mjs";
import { runPipeline, failureSummary, BusyError } from "./runner.mjs";

function checkoutOf(dir) {
  const found = git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel", "--show-prefix"]);
  if (!found) return null;
  const [repository, top, prefix] = found.toString("utf8").split("\n");
  return { repository, top, prefix };
}

export function folderToCheck(projectDir, cwd) {
  const project = checkoutOf(projectDir);
  const here = cwd ? checkoutOf(cwd) : null;
  const inAnotherWorktree = project && here && here.repository === project.repository && here.top !== project.top;
  return inAnotherWorktree ? join(here.top, project.prefix) : projectDir;
}

export const notChecked = (why) => `Verification factory: NOT CHECKED. ${why}`;

function notLanded(run) {
  const station = run.stations.find((s) => s.id === run.failedStation);
  const failed = station.checks.filter((c) => !c.ok).map((c) => `"${c.name}"`).join(", ");
  return `Verification factory: NOT LANDED. The "${station.label}" station failed (${failed}) on the current code. Run "factory status" to see the output.`;
}

const allow = (reason, notice, run) => ({ action: "allow", reason, ...(notice && { notice }), ...(run && { run }) });

export async function handleStop(root, input) {
  let config;
  try {
    config = await loadConfig(root);
  } catch (e) {
    if (e instanceof ConfigError) return allow("no-config", notChecked(e.message));
    throw e;
  }
  const session = input.session_id;
  const state = await readState(root);
  const fp = await fingerprint(root);
  if (!input.stop_hook_active) await writeBlocks(root, session, 0);
  const blocks = await readBlocks(root, session);
  const unchanged = state.lastFingerprint === fp && blocks === 0;
  if (unchanged && state.lastOk) return allow("unchanged");
  let run;
  try {
    run = await runPipeline(root, config, { trigger: "claude-code" });
  } catch (e) {
    if (e instanceof BusyError) return allow("busy", notChecked("Claude stopped while another run was in progress, so this stop was not checked. The next stop will be."));
    throw e;
  }
  await writeState(root, { lastFingerprint: run.fingerprint, lastOk: run.ok, lastRunId: run.id });
  if (run.ok) {
    await writeBlocks(root, session, 0);
    return allow("passed", null, run);
  }
  if (unchanged) return allow("unchanged", notLanded(run), run);
  if (!config.hook.block || blocks >= config.hook.maxRetries) return allow("not-blocking", notLanded(run), run);
  await writeBlocks(root, session, blocks + 1);
  return { action: "block", reason: failureSummary(run), run };
}

export async function readStdinJson() {
  if (process.stdin.isTTY) return {};
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  try {
    return JSON.parse(text || "{}");
  } catch {
    return {};
  }
}

const SHARED_SETTINGS = ".claude/settings.json";
const PERSONAL_SETTINGS = ".claude/settings.local.json";

const CALLS_THE_FACTORY = /(?:^|[\s/\\"'])(?:verification-factory|factory(?:\.mjs)?)["']? hook$/;
const NAMES_A_PATH_ON_ONE_MACHINE = /["'](?:\/|[A-Za-z]:\\)[^"']*factory\.mjs["'] hook$/;

const stopHooks = (settings) => {
  const groups = settings?.hooks?.Stop;
  return Array.isArray(groups) ? groups.flatMap((g) => (Array.isArray(g?.hooks) ? g.hooks : [])) : [];
};
const factoryHookIn = (settings) => stopHooks(settings).find((h) => typeof h?.command === "string" && CALLS_THE_FACTORY.test(h.command.trim()));

async function readSettings(file) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${file} exists but is not valid JSON. Fix it, then run this again.`);
  }
}

export async function hookInstalled(root) {
  for (const name of [SHARED_SETTINGS, PERSONAL_SETTINGS]) {
    const settings = await readSettings(join(root, name)).catch(() => null);
    if (factoryHookIn(settings)) return true;
  }
  return false;
}

export function hookCommand() {
  return `${thisMachinesFactory()} hook`;
}

export async function installHook(root) {
  const shared = join(root, SHARED_SETTINGS);
  const sharedHook = factoryHookIn(await readSettings(shared));
  if (sharedHook) return { file: shared, changed: false, worksOnOneMachineOnly: NAMES_A_PATH_ON_ONE_MACHINE.test(sharedHook.command.trim()) };

  const file = join(root, PERSONAL_SETTINGS);
  const settings = (await readSettings(file)) ?? {};
  const command = hookCommand();
  const existing = factoryHookIn(settings);
  if (existing?.command === command) return { file, changed: false, worksOnOneMachineOnly: false };
  const replaced = existing?.command ?? null;
  if (existing) existing.command = command;
  else {
    settings.hooks ??= {};
    settings.hooks.Stop ??= [];
    settings.hooks.Stop.push({ hooks: [{ type: "command", command, timeout: 600 }] });
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(settings, null, 2) + "\n");
  await keepOutOfGit(root, PERSONAL_SETTINGS);
  return { file, changed: true, replaced };
}
