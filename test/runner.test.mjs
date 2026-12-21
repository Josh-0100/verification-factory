import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.mjs";
import { runPipeline } from "../src/runner.mjs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { listRuns, readEventsFrom, acquireLock, releaseLock } from "../src/store.mjs";
import { project, pass, fail } from "./helpers.mjs";

test("a passing pipeline lands and logs events in order", async () => {
  const root = await project({ stages: [{ id: "static", checks: [pass("lint"), pass("tests")] }, { id: "sweep", layer: "prose", checks: [pass()] }] });
  const run = await runPipeline(root, await loadConfig(root));
  assert.equal(run.ok, true);
  assert.equal(run.failedStation, null);
  const { events } = await readEventsFrom(root, 0);
  assert.deepEqual(
    events.map((e) => e.type),
    ["run:start", "station:start", "check:start", "check:end", "check:start", "check:end", "station:end", "station:start", "check:start", "check:end", "station:end", "run:end"],
  );
  assert.equal((await listRuns(root))[0].id, run.id);
});

test("a failing station stops the line and later stations are skipped", async () => {
  const root = await project({ stages: [{ id: "static", checks: [pass(), fail("tests")] }, { id: "sweep", layer: "prose", checks: [pass()] }] });
  const run = await runPipeline(root, await loadConfig(root));
  assert.equal(run.ok, false);
  assert.equal(run.failedStation, "static");
  const bad = run.stations[0].checks.find((c) => !c.ok);
  assert.equal(bad.code, 3);
  assert.match(bad.output, /boom/);
  assert.equal(run.stations[1].skipped, true);
});

test("parallel stations run at the same time", async () => {
  const waitsFor = (mine, other) => ({ name: mine, run: `touch ${mine}; until [ -e ${other} ]; do sleep 0.05; done`, timeout: 20 });
  const root = await project({ stages: [{ parallel: [{ id: "a", checks: [waitsFor("a", "b")] }, { id: "b", checks: [waitsFor("b", "a")] }] }] });
  const run = await runPipeline(root, await loadConfig(root));
  assert.equal(run.ok, true, "each station waits for the other to start, so they ran one after the other");
});

test("a check that runs too long is stopped and fails", async () => {
  const root = await project({ stages: [{ id: "static", checks: [{ name: "hang", run: "node -e \"setInterval(()=>{},1000)\"", timeout: 0.5 }] }] });
  const run = await runPipeline(root, await loadConfig(root));
  assert.equal(run.ok, false);
  assert.equal(run.stations[0].checks[0].timedOut, true);
});

test("two runs can't overlap in one project", async () => {
  const root = await project({ stages: [{ id: "static", checks: [pass()] }] });
  assert.equal(await acquireLock(root), true);
  await assert.rejects(runPipeline(root, await loadConfig(root)), /already in progress/);
  await releaseLock(root);
  assert.equal((await runPipeline(root, await loadConfig(root))).ok, true);
});

test("a lock left behind by a crashed or old run doesn't block the next run", async () => {
  const root = await project({ stages: [{ id: "static", checks: [pass()] }] });
  await acquireLock(root);
  await writeFile(join(root, ".factory", "run.lock"), `${process.pid} ${Date.now() - 3 * 60 * 60 * 1000}`);
  assert.equal((await runPipeline(root, await loadConfig(root))).ok, true);
});

test("a check that ignores being asked to stop is stopped anyway", async () => {
  const root = await project({ stages: [{ id: "static", checks: [{ name: "stubborn", run: "trap '' TERM; while :; do sleep 0.1; done", timeout: 0.2 }] }] });
  const run = await runPipeline(root, await loadConfig(root));
  assert.equal(run.stations[0].checks[0].timedOut, true);
});

test("only one of many simultaneous runs gets the lock, even when a crashed run left one behind", async () => {
  for (const leftBehind of [null, "999999 1", ""]) {
    const root = await project({ stages: [{ id: "static", checks: [pass()] }] });
    await mkdir(join(root, ".factory"));
    if (leftBehind !== null) await writeFile(join(root, ".factory", "run.lock"), leftBehind);
    const got = await Promise.all(Array.from({ length: 20 }, () => acquireLock(root)));
    assert.equal(got.filter(Boolean).length, 1);
    assert.deepEqual((await readdir(join(root, ".factory"))).sort(), ["run.lock", "runs"]);
  }
});
