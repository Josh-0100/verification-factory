import { test } from "node:test";
import assert from "node:assert/strict";
import { normalize, ConfigError, detectConfig } from "../src/config.mjs";
import { project } from "./helpers.mjs";

test("a parallel stage becomes one group with several stations", () => {
  const cfg = normalize({
    stages: [
      { id: "static", checks: [{ run: "true" }] },
      { parallel: [{ id: "a", layer: "verification", checks: [{ run: "true" }] }, { id: "b", layer: "verification", checks: [{ run: "true" }] }] },
    ],
  });
  assert.deepEqual(cfg.stages.map((g) => g.map((s) => s.id)), [["static"], ["a", "b"]]);
  assert.equal(cfg.stages[0][0].checks[0].timeout, 300);
  assert.deepEqual(cfg.hook, { block: true, maxRetries: 3, watch: [] });
});

test("bad configs are rejected with a message that names the problem", () => {
  assert.throws(() => normalize({ stages: [] }), ConfigError);
  assert.throws(() => normalize({ stages: [{ id: "x", checks: [{}] }] }), /needs a "run" command/);
  assert.throws(() => normalize({ stages: [{ id: "x", checks: [{ run: "a" }] }, { id: "x", checks: [{ run: "b" }] }] }), /used twice/);
  assert.throws(() => normalize({ stages: [{ id: "x", layer: "vibes", checks: [{ run: "a" }] }] }), /layer "vibes"/);
});

test("init detects lint, types and tests from package.json", async () => {
  const root = await project({ stages: [{ id: "x", checks: [{ run: "true" }] }] }, {
    "package.json": JSON.stringify({ name: "demo", scripts: { lint: "eslint .", typecheck: "tsc --noEmit", test: "vitest run", verify: "node verify.js" } }),
  });
  const cfg = await detectConfig(root);
  const runs = cfg.stages.flatMap((s) => (s.parallel ?? [s]).flatMap((x) => x.checks.map((c) => c.run)));
  assert.ok(runs.includes("npm run lint"));
  assert.ok(runs.includes("npm run typecheck"));
  assert.ok(runs.includes("npm test"));
  assert.ok(runs.includes("npm run verify"));
  assert.ok(runs.includes("factory check rules"));
  assert.ok(runs.includes("factory check comments --max 0 ."));
  assert.equal(cfg.stages[0].id, "codebase");
  assert.deepEqual(cfg.rules, []);
  normalize(cfg);
});

test("hook settings that can't work are refused", () => {
  const stages = [{ id: "a", checks: [{ run: "true" }] }];
  for (const maxRetries of ["lots", -1, 1.5]) assert.throws(() => normalize({ stages, hook: { maxRetries } }), /maxRetries/);
  assert.throws(() => normalize({ stages, hook: { block: "no" } }), /hook\.block/);
});
