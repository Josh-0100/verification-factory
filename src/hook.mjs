import { readFile, writeFile, mkdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { thisMachinesFactory } from "./self.mjs";
import { keepOutOfGit } from "./gitignore.mjs";
import { ConfigError, loadConfig } from "./config.mjs";
import { fingerprint } from "./fingerprint.mjs";
import { checkoutOf } from "./git.mjs";
import { foldersToCheck } from "./worktrees.mjs";
import { goodToKnow, needsApproval, undoOrExplain, whatWasLoosened } from "./loosened.mjs";
import { readBlocks, readState, readTold, writeBlocks, writeState, writeTold } from "./store.mjs";
import { shareRoom } from "./failure.mjs";
import { runPipeline, evidenceLost, failedStations, failureSummary, BusyError, MESSAGE_LIMIT } from "./runner.mjs";

export const notChecked = (why) => `Verification factory: NOT CHECKED. ${why}`;

const allow = (reason, notice, run) => ({ action: "allow", reason, ...(notice && { notice }), ...(run && { run }) });

async function sameFolder(a, b) {
  const [realA, realB] = await Promise.all([a, b].map((folder) => realpath(folder).catch(() => folder)));
  return realA === realB;
}

async function checkFolder(folder, checkout, input) {
  try {
    return await handleStop(folder, input, { checkout });
  } catch (e) {
    return allow("error", notChecked(`The factory hit an error: ${e.message}`));
  }
}

const CANNOT_CHECK = {
  gone: notChecked(`This worktree, or the project's folder in it, is no longer there. If its code moved, check it in its new place. If you deleted the worktree, run "git worktree prune". If it was locked, run "git worktree unlock" with its path first.`),
  unreadable: notChecked(`Claude is working here, but git can't read this checkout. If the project's main folder was moved or renamed, run "git worktree repair" with this path from the main folder.`),
};

async function checkWorktrees(projectDir, project, input) {
  try {
    const results = [];
    for (const { folder, checkout, problem } of await foldersToCheck(projectDir, project, input)) results.push({ folder, ...(problem ? allow(problem, CANNOT_CHECK[problem]) : await checkFolder(folder, checkout, input)) });
    return results;
  } catch (e) {
    return [{ folder: projectDir, ...allow("error", notChecked(`Any worktree Claude used was skipped, because the factory could not list them: ${e.message}`)) }];
  }
}

function whyBlocked({ run, loosening }, room) {
  if (!run || run.ok) return loosening.slice(0, room);
  if (!loosening) return failureSummary(run, room);
  const first = loosening.slice(0, Math.floor(room / 2));
  return `${first}\n\n${failureSummary(run, room - first.length - 2)}`;
}

export async function checkEverywhere(projectDir, input) {
  const claudeIsInTheProject = !input.cwd || (await sameFolder(projectDir, input.cwd));
  const about = (folder, text) => {
    if (folder !== projectDir) return `In the worktree "${folder}":\n${text}`;
    return claudeIsInTheProject ? text : `In the project folder "${folder}":\n${text}`;
  };
  const project = await checkoutOf(projectDir);
  const results = [{ folder: projectDir, ...(await checkFolder(projectDir, project, input)) }, ...(await checkWorktrees(projectDir, project, input))];
  const blocked = results.filter((r) => r.action === "block");
  const reason = shareRoom(blocked, MESSAGE_LIMIT - 2 * (blocked.length - 1), ({ folder, ...result }, room) => about(folder, whyBlocked(result, room - about(folder, "").length - 2))).join("\n\n");
  const notice = results.filter((r) => r.notice).map((r) => about(r.folder, r.notice)).join("\n");
  return { ...(reason && { decision: "block", reason: reason.toWellFormed() }), ...(notice && { systemMessage: notice.toWellFormed() }) };
}

function notLanded(run, root) {
  const failed = failedStations(run).map((s) => `The "${s.label}" station failed (${s.checks.map((c) => `"${c.name}"`).join(", ")}) on the current code.`);
  return `Verification factory: NOT LANDED. ${failed.join(" ")} Run factory status --root "${root}" to see the output.`;
}

async function compareChecks(root, checkout) {
  const loosened = await whatWasLoosened(root, checkout);
  if (!loosened) return {};
  const told = await readTold(root);
  const { waiting, worthKnowing } = loosened;
  await writeTold(root, [...waiting, ...worthKnowing]);
  const isNew = (change) => !told.includes(change);
  const canSendBack = loosened.hookBefore?.block ?? true;
  return { loosened, sendBack: canSendBack && waiting.some(isNew), news: worthKnowing.filter(isNew) };
}

export async function handleStop(root, input, { signal, checkout: known } = {}) {
  const checkout = known === undefined ? await checkoutOf(root) : known;
  const compared = await compareChecks(root, checkout).catch((e) => ({ problem: notChecked(`The factory could not tell whether the checks were loosened: ${e.message}`) }));
  const result = await runTheLine(root, input, { signal, checkout });
  const { loosened, sendBack, news = [], problem } = compared;
  const waiting = loosened?.waiting ?? [];
  if (loosened && result.run?.ok) await loosened.accept();
  const block = result.action === "block" || sendBack;
  const notices = [result.notice, problem, waiting.length && !block && needsApproval(loosened, root), news.length && goodToKnow(news)].filter(Boolean);
  return {
    ...result,
    action: block ? "block" : result.action,
    notice: notices.join("\n") || undefined,
    loosened: waiting,
    ...(waiting.length && block && { loosening: undoOrExplain(loosened) }),
    ...(block && !result.run?.stations && { reason: "loosened" }),
  };
}

async function runTheLine(root, input, { signal, checkout }) {
  let config;
  try {
    config = await loadConfig(root);
  } catch (e) {
    if (e instanceof ConfigError) return allow("no-config", notChecked(e.message));
    throw e;
  }
  const session = input.session_id;
  const state = await readState(root);
  const fp = await fingerprint(root, config.hook.watch, checkout);
  if (!input.stop_hook_active) await writeBlocks(root, session, 0);
  const blocks = await readBlocks(root, session);
  const unchanged = state.lastFingerprint === fp && blocks === 0;
  if (unchanged && state.lastOk) return allow("unchanged");
  let run;
  try {
    run = await runPipeline(root, config, { trigger: "claude-code", fingerprint: fp, signal });
  } catch (e) {
    if (e instanceof BusyError) return allow("busy", notChecked("Claude stopped while another run was in progress, so this stop was not checked. The next stop will be."));
    throw e;
  }
  await writeState(root, { lastFingerprint: run.fingerprint, lastOk: run.ok, lastRunId: run.id });
  if (run.ok) {
    await writeBlocks(root, session, 0);
    return allow("passed", evidenceLost(run), run);
  }
  if (unchanged) return allow("unchanged", notLanded(run, root), run);
  if (!config.hook.block || blocks >= config.hook.maxRetries) return allow("not-blocking", notLanded(run, root), run);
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
