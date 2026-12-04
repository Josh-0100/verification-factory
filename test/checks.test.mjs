import { test } from "node:test";
import assert from "node:assert/strict";
import { countInSource, commentsCheck } from "../src/checks/comments.mjs";
import { smokeCheck } from "../src/checks/smoke.mjs";
import { checkLostUpdate } from "../src/model/lost-update.mjs";
import { project, pass } from "./helpers.mjs";

test("comment counting covers line and block comments but not shebangs or strings", () => {
  const src = ["#!/usr/bin/env node", "// one", "const a = 1;", "/* two", "   three */", "const url = 'http://x';", "/** four */"].join("\n");
  assert.equal(countInSource(src), 4);
});

test("the comment budget fails when a change adds comments", async () => {
  const root = await project({ stages: [{ id: "s", checks: [pass()] }] }, { "a.js": "// hi\nconst a = 1;\n" });
  assert.equal((await commentsCheck(root, ["."], 1)).ok, true);
  const over = await commentsCheck(root, ["."], 0);
  assert.equal(over.ok, false);
  assert.match(over.output, /Over budget by 1/);
});

test("the dashboard serves its page and refuses runs from other sites", async () => {
  const root = await project({ name: "demo", stages: [{ id: "static", checks: [pass()] }] });
  const r = await smokeCheck(root);
  assert.equal(r.ok, true, r.output);
});

test("the lost-update model finds the bug without a lock", () => {
  const r = checkLostUpdate(2, false);
  assert.equal(r.holds, false);
  assert.deepEqual(r.path.map((a) => a.k), ["open", "open", "save", "save"]);
  assert.equal(r.states, 13);
});

test("the lost-update model holds with a version check", () => {
  for (const n of [2, 3]) assert.equal(checkLostUpdate(n, true).holds, true);
});
