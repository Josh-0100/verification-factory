import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { handleStop, installHook, hookInstalled } from "../src/hook.mjs";
import { project, pass, fail } from "./helpers.mjs";

test("a failing change blocks Claude and says what failed", async () => {
  const root = await project({ stages: [{ id: "static", label: "Static orbit", checks: [fail("tests")] }] }, { "a.js": "1" });
  const r = await handleStop(root, { stop_hook_active: false });
  assert.equal(r.action, "block");
  assert.match(r.reason, /"Static orbit" station failed/);
  assert.match(r.reason, /boom/);
  assert.match(r.reason, /Do not weaken, skip or delete the check/);
});

test("an unchanged project isn't rerun, so Claude isn't nagged", async () => {
  const root = await project({ stages: [{ id: "static", checks: [fail()] }] }, { "a.js": "1" });
  assert.equal((await handleStop(root, {})).action, "block");
  const again = await handleStop(root, { stop_hook_active: true });
  assert.equal(again.action, "allow");
  assert.equal(again.reason, "unchanged");
});

test("blocking stops after maxRetries attempts in one turn", async () => {
  const root = await project({ stages: [{ id: "static", checks: [fail()] }], hook: { maxRetries: 2 } }, { "a.js": "1" });
  const results = [];
  for (let i = 0; i < 4; i++) {
    await writeFile(join(root, "a.js"), String(i + 2));
    results.push((await handleStop(root, { stop_hook_active: i > 0 })).action);
  }
  assert.deepEqual(results, ["block", "block", "allow", "allow"]);
});

test("a new turn from the user resets the retry count", async () => {
  const root = await project({ stages: [{ id: "static", checks: [fail()] }], hook: { maxRetries: 1 } }, { "a.js": "1" });
  assert.equal((await handleStop(root, { stop_hook_active: false })).action, "block");
  await writeFile(join(root, "a.js"), "2");
  assert.equal((await handleStop(root, { stop_hook_active: true })).action, "allow");
  await writeFile(join(root, "a.js"), "3");
  assert.equal((await handleStop(root, { stop_hook_active: false })).action, "block");
});

test("a passing change lets Claude finish", async () => {
  const root = await project({ stages: [{ id: "static", checks: [pass()] }] }, { "a.js": "1" });
  assert.equal((await handleStop(root, {})).action, "allow");
});

test("installing the hook keeps existing settings and doesn't duplicate", async () => {
  const root = await project({ stages: [{ id: "static", checks: [pass()] }] });
  await mkdir(join(root, ".claude"));
  await writeFile(join(root, ".claude", "settings.json"), JSON.stringify({ model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } }));
  assert.equal((await installHook(root)).changed, true);
  assert.equal((await installHook(root)).changed, false);
  const s = JSON.parse(await readFile(join(root, ".claude", "settings.json"), "utf8"));
  assert.equal(s.model, "opus");
  assert.equal(s.hooks.Stop.length, 2);
  assert.match(s.hooks.Stop[1].hooks[0].command, / hook$/);
});

test("the dashboard sees the hook only once it is installed", async () => {
  const root = await project({ stages: [{ id: "static", checks: [pass()] }] });
  assert.equal(await hookInstalled(root), false);
  await installHook(root);
  assert.equal(await hookInstalled(root), true);
});

test("an unrelated Stop hook or a broken settings file doesn't count as installed", async () => {
  const root = await project({ stages: [{ id: "static", checks: [pass()] }] });
  await mkdir(join(root, ".claude"));
  await writeFile(join(root, ".claude", "settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } }));
  assert.equal(await hookInstalled(root), false);
  await writeFile(join(root, ".claude", "settings.json"), "{ not json");
  assert.equal(await hookInstalled(root), false);
});
