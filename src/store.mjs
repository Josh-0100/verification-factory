import { appendFile, mkdir, readFile, writeFile, readdir, open, stat, unlink, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

export const DIR = ".factory";
const STALE_MS = 2 * 60 * 60 * 1000;

export async function ensureStore(root) {
  await mkdir(join(root, DIR, "runs"), { recursive: true });
}

export async function appendEvent(root, ev) {
  await ensureStore(root);
  const line = JSON.stringify({ ts: Date.now(), ...ev }) + "\n";
  await appendFile(join(root, DIR, "events.jsonl"), line);
}

export async function readEventsFrom(root, offset) {
  const p = join(root, DIR, "events.jsonl");
  let size;
  try {
    size = (await stat(p)).size;
  } catch {
    return { events: [], offset: 0 };
  }
  if (size < offset) offset = 0;
  if (size === offset) return { events: [], offset };
  const fh = await open(p, "r");
  try {
    const buf = Buffer.alloc(size - offset);
    await fh.read(buf, 0, buf.length, offset);
    const text = buf.toString("utf8");
    const end = text.lastIndexOf("\n") + 1;
    const events = text
      .slice(0, end)
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    return { events, offset: offset + Buffer.byteLength(text.slice(0, end)) };
  } finally {
    await fh.close();
  }
}

export async function appendMetric(root, m) {
  await ensureStore(root);
  await appendFile(join(root, DIR, "metrics.jsonl"), JSON.stringify({ ts: Date.now(), ...m }) + "\n");
}

export async function readMetrics(root, perName = 60) {
  let text = "";
  try {
    text = await readFile(join(root, DIR, "metrics.jsonl"), "utf8");
  } catch {
    return {};
  }
  const series = {};
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const m = JSON.parse(line);
      (series[m.name] ??= []).push({ ts: m.ts, runId: m.runId, value: m.value });
    } catch {}
  }
  for (const k in series) series[k] = series[k].slice(-perName);
  return series;
}

export async function eventsSize(root) {
  try {
    return (await stat(join(root, DIR, "events.jsonl"))).size;
  } catch {
    return 0;
  }
}

export async function saveRun(root, run) {
  await ensureStore(root);
  await writeFile(join(root, DIR, "runs", `${run.id}.json`), JSON.stringify(run, null, 2));
}

export async function readRun(root, id) {
  if (!/^[0-9a-z-]+$/.test(id)) return null;
  try {
    return JSON.parse(await readFile(join(root, DIR, "runs", `${id}.json`), "utf8"));
  } catch {
    return null;
  }
}

export async function listRuns(root, limit = 20) {
  let names = [];
  try {
    names = (await readdir(join(root, DIR, "runs"))).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  names.sort().reverse();
  const runs = [];
  for (const n of names.slice(0, limit)) {
    const r = await readRun(root, n.slice(0, -5));
    if (r) runs.push({ id: r.id, trigger: r.trigger, startedAt: r.startedAt, ms: r.ms, ok: r.ok, failedStation: r.failedStation ?? null });
  }
  return runs;
}

const blocksFile = (root, session) => join(root, DIR, "blocks", encodeURIComponent(session ?? "unnamed"));

export async function readBlocks(root, session) {
  return Number(await readFile(blocksFile(root, session), "utf8").catch(() => "0"));
}

export async function writeBlocks(root, session, count) {
  const file = blocksFile(root, session);
  if (count === 0) return rm(file, { force: true });
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, String(count));
}

const worktreesFile = (root, session) => join(root, DIR, "worktrees", encodeURIComponent(session ?? "unnamed"));

export async function readWorktrees(root, session) {
  const text = await readFile(worktreesFile(root, session), "utf8").catch(() => "[]");
  return JSON.parse(text);
}

export async function rememberWorktree(root, session, folder) {
  const known = await readWorktrees(root, session);
  if (known.includes(folder)) return;
  const file = worktreesFile(root, session);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify([...known, folder]));
}

export async function readState(root) {
  try {
    return JSON.parse(await readFile(join(root, DIR, "state.json"), "utf8"));
  } catch {
    return {};
  }
}

export async function writeState(root, state) {
  await ensureStore(root);
  await writeFile(join(root, DIR, "state.json"), JSON.stringify(state, null, 2));
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

export async function acquireLock(root) {
  await ensureStore(root);
  const p = join(root, DIR, "run.lock");
  try {
    const fh = await open(p, "wx");
    await fh.writeFile(`${process.pid} ${Date.now()}`);
    await fh.close();
    return true;
  } catch {
    const [pid, at] = (await readFile(p, "utf8").catch(() => "")).split(" ").map(Number);
    if (pid && alive(pid) && Date.now() - (at || 0) < STALE_MS) return false;
    await unlink(p).catch(() => {});
    return acquireLock(root);
  }
}

export async function releaseLock(root) {
  await unlink(join(root, DIR, "run.lock")).catch(() => {});
}
