import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { thisMachinesFactory } from "./self.mjs";
import { keepOutOfGit } from "./gitignore.mjs";
import { loadConfig } from "./config.mjs";
import { fingerprint } from "./fingerprint.mjs";
import { readState, writeState } from "./store.mjs";
import { runPipeline, failureSummary, BusyError } from "./runner.mjs";

export async function handleStop(root, input) {
  const config = await loadConfig(root);
  const state = await readState(root);
  const fp = await fingerprint(root);
  const blocks = input.stop_hook_active ? state.blocks ?? 0 : 0;
  const sentBackToFix = blocks > 0;
  if (state.lastFingerprint === fp && !sentBackToFix) return { action: "allow", reason: "unchanged" };
  let run;
  try {
    run = await runPipeline(root, config, { trigger: "claude-code" });
  } catch (e) {
    if (e instanceof BusyError) return { action: "allow", reason: "busy" };
    throw e;
  }
  const next = { lastFingerprint: run.fingerprint, lastOk: run.ok, lastRunId: run.id, blocks: run.ok ? 0 : blocks };
  if (run.ok || !config.hook.block || next.blocks >= config.hook.maxRetries) {
    await writeState(root, next);
    return { action: "allow", reason: run.ok ? "passed" : "not-blocking", run };
  }
  next.blocks += 1;
  await writeState(root, next);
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
