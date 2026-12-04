import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendEvent, saveRun, acquireLock, releaseLock } from "./store.mjs";
import { fingerprint } from "./fingerprint.mjs";
import { makeCheckDir, collectGlobs, listEvidence } from "./evidence.mjs";
import { envWhereFactoryIsThisOne } from "./self.mjs";

const TAIL = 8000;

export class BusyError extends Error {}

function runCheck(root, check, runId, evidenceDir) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let out = "";
    const child = spawn(check.run, { cwd: root, shell: true, env: { ...envWhereFactoryIsThisOne(process.env), FORCE_COLOR: "0", CI: "1", FACTORY_RUN_ID: runId, FACTORY_ROOT: root, FACTORY_EVIDENCE_DIR: evidenceDir }, detached: process.platform !== "win32" });
    const take = (d) => {
      out += d.toString("utf8");
      if (out.length > TAIL * 4) out = out.slice(-TAIL * 2);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    }, check.timeout * 1000);
    child.on("error", (e) => {
      out += `\n${e.message}`;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const tail = out.length > TAIL ? "…" + out.slice(-TAIL) : out;
      resolve({
        name: check.name,
        run: check.run,
        ok: code === 0 && !timedOut,
        code: timedOut ? null : code,
        timedOut,
        ms: Date.now() - t0,
        output: timedOut ? `${tail}\nTimed out after ${check.timeout}s.` : tail,
      });
    });
  });
}

async function runStation(root, runId, station, emit) {
  const t0 = Date.now();
  await emit({ type: "station:start", runId, station: station.id });
  const checks = [];
  for (const [i, c] of station.checks.entries()) {
    await emit({ type: "check:start", runId, station: station.id, check: c.name });
    const dir = await makeCheckDir(root, runId, station.id, i, c.name);
    const started = Date.now();
    const r = await runCheck(root, c, runId, dir);
    await collectGlobs(root, c.evidence, started, dir);
    r.evidence = await listEvidence(root, runId, dir);
    r.features = c.features;
    checks.push(r);
    await emit({ type: "check:end", runId, station: station.id, check: c.name, ok: r.ok, code: r.code, ms: r.ms, evidence: r.evidence.length });
  }
  const ok = checks.every((c) => c.ok);
  await emit({ type: "station:end", runId, station: station.id, ok, ms: Date.now() - t0 });
  return { id: station.id, label: station.label, layer: station.layer, ok, ms: Date.now() - t0, checks };
}

export async function runPipeline(root, config, { trigger = "manual", onEvent } = {}) {
  if (!(await acquireLock(root))) throw new BusyError("A factory run is already in progress for this project.");
  const id = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14) + "-" + randomBytes(2).toString("hex");
  const emit = async (ev) => {
    await appendEvent(root, ev);
    onEvent?.(ev);
  };
  const t0 = Date.now();
  try {
    const fp = await fingerprint(root);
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
      const results = await Promise.all(group.map((s) => runStation(root, id, s, emit)));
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

export function failureSummary(run) {
  const st = run.stations.find((s) => s.id === run.failedStation);
  const lines = [`Verification factory: the "${st?.label ?? run.failedStation}" station failed, so this change has not landed.`];
  for (const c of st?.checks.filter((c) => !c.ok) ?? []) {
    lines.push(`\nCheck "${c.name}" (${c.run}) ${c.timedOut ? "timed out" : `exited with code ${c.code}`}. Last output:\n${c.output.slice(-2500)}`);
  }
  lines.push("\nFix the root cause, then finish again. Do not weaken, skip or delete the check to make it pass.");
  return lines.join("\n");
}
