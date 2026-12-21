import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { appendEvent, saveRun, acquireLock, releaseLock } from "./store.mjs";
import { fingerprint } from "./fingerprint.mjs";
import { makeCheckDir, collectGlobs, listEvidence } from "./evidence.mjs";
import { describeFailure, findFailures, listThatFits, shareRoom } from "./failure.mjs";
import { envForThisFolder } from "./git.mjs";
import { envWhereFactoryIsThisOne } from "./self.mjs";

const TAIL = 8000;
const MOST_OUTPUT_KEPT = 5_000_000;
export const MESSAGE_LIMIT = 10000;
const LEAST_ROOM_PER_CHECK = 600;
const TIME_TO_STOP_NICELY = 2000;

export class BusyError extends Error {}

function runCheck(root, check, runId, evidenceDir, signal) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let start = "";
    let end = "";
    const child = spawn(check.run, { cwd: root, shell: true, env: { ...envWhereFactoryIsThisOne(envForThisFolder(process.env)), FORCE_COLOR: "0", CI: "1", FACTORY_RUN_ID: runId, FACTORY_ROOT: root, FACTORY_EVIDENCE_DIR: evidenceDir }, detached: process.platform !== "win32" });
    const take = (d) => {
      if (start.length < MOST_OUTPUT_KEPT) start += d;
      else end = (end + d).slice(-TAIL);
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const send = (how) => {
      try {
        process.kill(-child.pid, how);
      } catch {
        child.kill(how);
      }
    };
    let force;
    const stop = () => {
      send("SIGTERM");
      force = setTimeout(() => send("SIGKILL"), TIME_TO_STOP_NICELY);
    };
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, check.timeout * 1000);
    signal?.addEventListener("abort", stop);
    child.on("error", (e) => {
      take(`\n${e.message}`);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(force);
      signal?.removeEventListener("abort", stop);
      const out = end ? `${start}\n…some output left out…\n${end}` : start;
      const tail = out.length > TAIL ? "…" + out.slice(-TAIL) : out;
      resolve({
        name: check.name,
        run: check.run,
        ok: code === 0 && !timedOut,
        code: timedOut ? null : code,
        timedOut,
        ms: Date.now() - t0,
        output: timedOut ? `${tail}\nTimed out after ${check.timeout}s.` : tail,
        complete: out.length <= TAIL,
        everything: out,
      });
    });
  });
}

async function runStation(root, runId, station, emit, signal) {
  const t0 = Date.now();
  await emit({ type: "station:start", runId, station: station.id });
  const checks = [];
  for (const [i, c] of station.checks.entries()) {
    signal?.throwIfAborted();
    await emit({ type: "check:start", runId, station: station.id, check: c.name });
    const dir = await makeCheckDir(root, runId, station.id, i, c.name);
    const started = Date.now();
    const { everything, ...r } = await runCheck(root, c, runId, dir, signal);
    signal?.throwIfAborted();
    const lost = [];
    await collectGlobs(root, c.evidence, started, dir).catch((e) => lost.push(e.message));
    if (!r.ok) {
      const log = join(dir, "full-output.log");
      const saved = await mkdir(dir, { recursive: true }).then(() => writeFile(log, everything)).then(() => true, () => false);
      if (saved) r.log = relative(root, log).replace(/\\/g, "/");
      r.failures = findFailures(everything);
    }
    r.evidence = await listEvidence(root, runId, dir).catch((e) => {
      lost.push(e.message);
      return [];
    });
    if (lost.length) r.evidenceLost = lost.join(" ");
    r.features = c.features;
    checks.push(r);
    await emit({ type: "check:end", runId, station: station.id, check: c.name, ok: r.ok, code: r.code, ms: r.ms, evidence: r.evidence.length });
  }
  const ok = checks.every((c) => c.ok);
  await emit({ type: "station:end", runId, station: station.id, ok, ms: Date.now() - t0 });
  return { id: station.id, label: station.label, layer: station.layer, ok, ms: Date.now() - t0, checks };
}

export async function runPipeline(root, config, { trigger = "manual", onEvent, fingerprint: known, signal } = {}) {
  if (!(await acquireLock(root))) throw new BusyError("A factory run is already in progress for this project.");
  const id = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14) + "-" + randomBytes(2).toString("hex");
  const emit = async (ev) => {
    await appendEvent(root, ev);
    onEvent?.(ev);
  };
  const t0 = Date.now();
  try {
    const fp = known ?? (await fingerprint(root, config.hook.watch));
    await emit({ type: "run:start", runId: id, trigger, fingerprint: fp, stages: config.stages.map((g) => g.map((s) => s.id)) });
    const stations = [];
    let failed = null;
    for (const group of config.stages) {
      if (failed) {
        for (const s of group) {
          stations.push({ id: s.id, label: s.label, layer: s.layer, skipped: true, ok: null, ms: 0, checks: [] });
          await emit({ type: "station:skip", runId: id, station: s.id });
        }
        continue;
      }
      const finished = await Promise.allSettled(group.map((s) => runStation(root, id, s, emit, signal)));
      const broken = finished.find((f) => f.status === "rejected");
      if (broken) throw broken.reason;
      const results = finished.map((f) => f.value);
      stations.push(...results);
      const bad = results.find((r) => !r.ok);
      if (bad) failed = bad.id;
    }
    const run = { id, trigger, fingerprint: fp, startedAt: t0, ms: Date.now() - t0, ok: !failed, failedStation: failed, stations };
    await saveRun(root, run);
    await emit({ type: "run:end", runId: id, ok: run.ok, failedStation: failed, ms: run.ms });
    return run;
  } finally {
    await releaseLock(root);
  }
}

const FIX_IT = "\n\nFix the root cause, then finish again. Do not weaken, skip or delete the check to make it pass.";

export function failedStations(run) {
  return run.stations.filter((s) => s.ok === false).map((s) => ({ ...s, checks: s.checks.filter((c) => !c.ok) }));
}

export function evidenceLost(run) {
  const checks = run.stations.flatMap((s) => s.checks).filter((c) => c.evidenceLost);
  if (!checks.length) return null;
  return `Verification factory: ${run.ok ? "every check passed, but " : ""}evidence for ${checks.map((c) => `"${c.name}" could not be saved (${c.evidenceLost})`).join(", ")}.`;
}

const quoted = (checks) => checks.map((c) => `"${c.name.length > 100 ? `${c.name.slice(0, 100)}…` : c.name}"`);

export function failureSummary(run, limit = MESSAGE_LIMIT) {
  const stations = failedStations(run);
  const checks = stations.flatMap((s) => s.checks);
  const namesRoom = Math.floor(limit / 2 / stations.length);
  const opening = stations.map((s) => `Verification factory: the "${s.label}" station failed, so this change has not landed. Failed checks: ${listThatFits(quoted(s.checks), namesRoom, ", ")}.`).join("\n");
  const room = limit - opening.length - FIX_IT.length;
  const described = checks.slice(0, Math.max(1, Math.floor(room / LEAST_ROOM_PER_CHECK)));
  const details = shareRoom(described, room, (check, share) => `\n\n${describeFailure(check, share - 2)}`).join("");
  return (opening + details).slice(0, limit - FIX_IT.length) + FIX_IT;
}
