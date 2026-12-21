import { createHash, randomUUID } from "node:crypto";
import { appendFile, link, mkdir, readFile, rename, writeFile, readdir, open, stat, unlink, rm } from "node:fs/promises";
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

async function holderOf(path) {
  const text = await readFile(path, "utf8").catch(() => "");
  const [pid, at] = text.split(" ").map(Number);
  return { id: text.replace(/\W+/g, "-") || "nobody", isRunning: Boolean(pid) && alive(pid) && Date.now() - (at || 0) < STALE_MS };
}

async function takeLock(path) {
  const mine = `${path}.${randomUUID()}`;
  await writeFile(mine, `${process.pid} ${Date.now()} ${randomUUID()}`);
  try {
    await link(mine, path);
    return true;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    const holder = await holderOf(path);
    if (holder.isRunning) return false;
    const claim = `${path}.after-${createHash("sha256").update(holder.id).digest("hex").slice(0, 12)}`;
    if (!(await takeLock(claim))) return false;
    const stillAbandoned = (await holderOf(path)).id === holder.id;
    if (stillAbandoned) await rename(mine, path);
    await rm(claim, { force: true });
    return stillAbandoned;
  } finally {
    await rm(mine, { force: true });
  }
}

export async function acquireLock(root) {
  await ensureStore(root);
  return takeLock(join(root, DIR, "run.lock"));
}

export async function releaseLock(root) {
  await unlink(join(root, DIR, "run.lock")).catch(() => {});
}

const TOLD = "told.json";

export async function readTold(root) {
  const text = await readFile(join(root, DIR, TOLD), "utf8").catch(() => "[]");
  try {
    return JSON.parse(text);
  } catch {
    return [];
  }
}

export async function writeTold(root, changes) {
  await ensureStore(root);
  await writeFile(join(root, DIR, TOLD), JSON.stringify(changes));
}
