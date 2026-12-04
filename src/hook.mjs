import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { selfCommand } from "./self.mjs";
import { loadConfig } from "./config.mjs";
import { fingerprint } from "./fingerprint.mjs";
import { readState, writeState } from "./store.mjs";
import { runPipeline, failureSummary, BusyError } from "./runner.mjs";

export async function handleStop(root, input) {
  const config = await loadConfig(root);
  const state = await readState(root);
  const fp = await fingerprint(root);
  if (state.lastFingerprint === fp) return { action: "allow", reason: "unchanged" };
  const blocks = input.stop_hook_active ? state.blocks ?? 0 : 0;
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

const isFactoryHook = (h) => /(factory\.mjs"|verification-factory) hook$/.test(h?.command ?? "");
const hasFactoryHook = (settings) => {
  const groups = settings?.hooks?.Stop;
  return Array.isArray(groups) && groups.some((g) => Array.isArray(g?.hooks) && g.hooks.some(isFactoryHook));
};
const settingsFile = (root) => join(root, ".claude", "settings.json");

export async function hookInstalled(root) {
  const text = await readFile(settingsFile(root), "utf8").catch(() => null);
  if (text === null) return false;
  try {
    return hasFactoryHook(JSON.parse(text));
  } catch {
    return false;
  }
}

export function hookCommand() {
  return `${selfCommand()} hook`;
}

export async function installHook(root) {
  const file = settingsFile(root);
  const dir = join(root, ".claude");
  let settings = {};
  try {
    settings = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw new Error(`${file} exists but is not valid JSON. Fix it, then run this again.`);
  }
  settings.hooks ??= {};
  settings.hooks.Stop ??= [];
  if (hasFactoryHook(settings)) return { file, changed: false };
  settings.hooks.Stop.push({ hooks: [{ type: "command", command: hookCommand(), timeout: 600 }] });
  await mkdir(dir, { recursive: true });
  await writeFile(file, JSON.stringify(settings, null, 2) + "\n");
  return { file, changed: true };
}
