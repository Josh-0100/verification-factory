import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, writeFile, readFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { checkEverywhere, handleStop, installHook, hookInstalled, hookCommand } from "../src/hook.mjs";
import { thisMachinesFactory } from "../src/self.mjs";
import { acquireLock, releaseLock } from "../src/store.mjs";
import { project, pass, fail } from "./helpers.mjs";

test("a failing change blocks Claude and says what failed", async () => {
  const root = await project({ stages: [{ id: "static", label: "Static orbit", checks: [fail("tests")] }] }, { "a.js": "1" });
  const r = await handleStop(root, { stop_hook_active: false });
  assert.equal(r.action, "block");
  assert.match(r.reason, /"Static orbit" station failed/);
  assert.match(r.reason, /boom/);
  assert.match(r.reason, /Do not weaken, skip or delete the check/);
});

test("an unchanged passing project isn't rerun", async () => {
  const root = await project({ stages: [{ id: "static", checks: [pass()] }] }, { "a.js": "1" });
  assert.equal((await handleStop(root, {})).reason, "passed");
  assert.equal((await handleStop(root, { stop_hook_active: true })).reason, "unchanged");
});

test("stopping again without fixing the failure is still blocked, up to maxRetries", async () => {
  const root = await project({ stages: [{ id: "static", checks: [fail()] }], hook: { maxRetries: 2 } }, { "a.js": "1" });
  const results = [];
  for (let i = 0; i < 3; i++) results.push((await handleStop(root, { stop_hook_active: i > 0 })).action);
  assert.deepEqual(results, ["block", "block", "allow"]);
});

test("a new turn that changes nothing isn't blocked by an old failure", async () => {
  const root = await project({ stages: [{ id: "static", checks: [fail()] }] }, { "a.js": "1" });
  assert.equal((await handleStop(root, { stop_hook_active: false })).action, "block");
  const nextTurn = await handleStop(root, { stop_hook_active: false });
  assert.deepEqual([nextTurn.action, nextTurn.reason], ["allow", "unchanged"]);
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

const failing = (hook) => project({ stages: [{ id: "static", label: "Static orbit", checks: [fail("tests")] }], ...(hook && { hook }) }, { "a.js": "1" });

test("when retries run out, the user is told the change has not landed", async () => {
  const root = await failing({ maxRetries: 1 });
  const blocked = await handleStop(root, {});
  assert.deepEqual([blocked.action, blocked.notice], ["block", undefined]);
  const letGo = await handleStop(root, { stop_hook_active: true });
  assert.equal(letGo.action, "allow");
  assert.match(letGo.notice, /NOT LANDED.*"Static orbit" station failed.*"tests"/s);
});

test("the notice repeats every turn until the code passes", async () => {
  const root = await project({ stages: [{ id: "static", checks: [{ name: "code", run: "grep -q good a.js" }] }], hook: { maxRetries: 1 } }, { "a.js": "bad" });
  await handleStop(root, {});
  for (let turn = 0; turn < 2; turn++) assert.match((await handleStop(root, {})).notice, /NOT LANDED/);
  await writeFile(join(root, "a.js"), "good");
  assert.equal((await handleStop(root, {})).notice, undefined);
  assert.equal((await handleStop(root, {})).notice, undefined);
});

test("the notice stops once the same code passes, even when the cause was outside the code", async () => {
  const root = await project({ stages: [{ id: "static", checks: [{ name: "service", run: "test -f .factory/service-up" }] }] }, { "a.js": "1" });
  assert.equal((await handleStop(root, {})).action, "block");
  await writeFile(join(root, ".factory", "service-up"), "");
  assert.equal((await handleStop(root, {})).notice, undefined);
});

test("a new turn gets its full retries even if the last turn used them up", async () => {
  const root = await failing({ maxRetries: 1 });
  await handleStop(root, {});
  await handleStop(root, { stop_hook_active: true });
  await handleStop(root, {});
  await writeFile(join(root, "a.js"), "2");
  assert.equal((await handleStop(root, { stop_hook_active: true })).action, "block");
});

test("a project set not to block still says the change has not landed", async () => {
  const r = await handleStop(await failing({ block: false }), {});
  assert.equal(r.action, "allow");
  assert.match(r.notice, /NOT LANDED/);
});

test("a broken or missing config is reported, not treated as a pass", async () => {
  const root = await failing();
  await writeFile(join(root, "factory.config.json"), "{ oops");
  assert.match((await handleStop(root, {})).notice, /NOT CHECKED.*not valid JSON/s);
  await rm(join(root, "factory.config.json"));
  assert.match((await handleStop(root, {})).notice, /NOT CHECKED.*No factory\.config\.json/s);
});

test("a stop during another run is reported as not checked, and checked next time", async () => {
  const root = await failing();
  await acquireLock(root);
  const during = await handleStop(root, {});
  await releaseLock(root);
  assert.equal(during.action, "allow");
  assert.match(during.notice, /NOT CHECKED.*another run/s);
  assert.equal((await handleStop(root, {})).action, "block");
});

test("each session has its own retries, and a second session hears about the failure", async () => {
  const root = await failing({ maxRetries: 2 });
  const stop = async (session_id, stop_hook_active) => (await handleStop(root, { session_id, stop_hook_active })).action;
  assert.equal(await stop("a", false), "block");
  const other = await handleStop(root, { session_id: "b", stop_hook_active: false });
  assert.match(other.notice, /NOT LANDED/);
  assert.deepEqual([await stop("a", true), await stop("a", true)], ["block", "allow"]);
});

test("the hook command prints the notice where Claude Code shows it to the user", async () => {
  const root = await failing({ block: false });
  const env = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  const factory = join(import.meta.dirname, "..", "bin", "factory.mjs");
  const r = spawnSync(process.execPath, [factory, "hook"], { cwd: root, env, input: JSON.stringify({ cwd: root }), encoding: "utf8" });
  const printed = JSON.parse(r.stdout);
  assert.equal(printed.decision, undefined);
  assert.match(printed.systemMessage, /NOT LANDED/);
});

test("a .factory folder that can't be written is reported instead of waiting forever", async () => {
  const root = await failing();
  await mkdir(join(root, ".factory", "runs"), { recursive: true });
  await chmod(join(root, ".factory"), 0o555);
  const { systemMessage } = await checkEverywhere(root, {});
  await chmod(join(root, ".factory"), 0o755);
  assert.match(systemMessage, /NOT CHECKED.*EACCES/);
});

test("a project folder that has gone is reported in plain words", async () => {
  const { systemMessage } = await checkEverywhere(join(await failing(), "gone"), { cwd: import.meta.dirname });
  assert.match(systemMessage, /NOT CHECKED\. No factory\.config\.json in/);
});

test("a failed check still blocks when its evidence can't be collected", async () => {
  const withEvidence = (run) => project({ stages: [{ id: "e2e", checks: [{ name: "e2e", run, evidence: ["*.txt"] }] }] });
  const dangling = await withEvidence('ln -s /nonexistent "$FACTORY_EVIDENCE_DIR/latest"; echo it broke; exit 1');
  const cleaned = await withEvidence("rm -rf .factory; echo x > report.txt; echo it broke; exit 1");
  const unreadable = await withEvidence("echo x > report.txt; chmod 000 report.txt; echo it broke; exit 1");
  for (const root of [dangling, cleaned, unreadable]) {
    const r = await handleStop(root, {});
    assert.equal(r.action, "block");
    assert.match(r.reason, /it broke/);
  }
});

test("a passing check whose evidence is lost lands, and the user is told", async () => {
  const root = await project({ stages: [{ id: "e2e", checks: [{ name: "e2e", run: "echo x > report.txt; chmod 000 report.txt", evidence: ["*.txt"] }] }] });
  const r = await handleStop(root, {});
  assert.equal(r.action, "allow");
  assert.match(r.notice, /evidence for "e2e"/);
});

const shared = (root) => join(root, ".claude", "settings.json");
const personal = (root) => join(root, ".claude", "settings.local.json");
const stopHook = (command) => ({ hooks: { Stop: [{ hooks: [{ type: "command", command }] }] } });
const stopCommands = async (file) => JSON.parse(await readFile(file, "utf8")).hooks.Stop.flatMap((g) => g.hooks.map((h) => h.command));
const hookProject = async () => {
  const root = await project({ stages: [{ id: "static", checks: [pass()] }] });
  await mkdir(join(root, ".claude"));
  return root;
};
const OLD_FORM = 'node "/Users/someone/Projects/verification-factory/bin/factory.mjs" hook';

test("installing the hook writes the personal settings file, keeps what is there and doesn't duplicate", async () => {
  const root = await hookProject();
  const sharedBefore = JSON.stringify({ model: "opus", ...stopHook("say done") });
  await writeFile(shared(root), sharedBefore);
  await writeFile(personal(root), JSON.stringify({ permissions: { allow: ["Bash(ls)"] }, ...stopHook("say mine") }));

  const first = await installHook(root);
  assert.deepEqual([first.file, first.changed], [personal(root), true]);
  assert.equal((await installHook(root)).changed, false);

  assert.equal(await readFile(shared(root), "utf8"), sharedBefore);
  const mine = JSON.parse(await readFile(personal(root), "utf8"));
  assert.deepEqual(mine.permissions, { allow: ["Bash(ls)"] });
  assert.deepEqual(await stopCommands(personal(root)), ["say mine", hookCommand()]);
  assert.equal(mine.hooks.Stop[1].hooks[0].timeout, 600);
});

test("the hook names this machine's factory, so its file is kept out of git", async () => {
  const root = await hookProject();
  await writeFile(join(root, ".gitignore"), "node_modules/");
  await installHook(root);
  await installHook(root);
  assert.match(hookCommand(), /^node ".*bin\/factory\.mjs" hook$/);
  assert.equal(await readFile(join(root, ".gitignore"), "utf8"), "node_modules/\n.claude/settings.local.json\n");
});

test("a hook an older factory wrote into the shared settings still counts and isn't doubled", async () => {
  for (const [oldCommand, worksOnOneMachineOnly] of [[OLD_FORM, true], ["npx verification-factory hook", false]]) {
    const root = await hookProject();
    const before = JSON.stringify(stopHook(oldCommand));
    await writeFile(shared(root), before);
    assert.equal(await hookInstalled(root), true);
    assert.deepEqual(await installHook(root), { file: shared(root), changed: false, worksOnOneMachineOnly });
    assert.equal(await readFile(shared(root), "utf8"), before);
    await assert.rejects(readFile(personal(root)), { code: "ENOENT" });
  }
});

test("a hook a team shares by hand as a command on PATH counts and isn't doubled", async () => {
  for (const byHand of ["factory hook", "verification-factory hook", "/usr/local/bin/factory hook", "node bin/factory.mjs hook"]) {
    const root = await hookProject();
    await writeFile(shared(root), JSON.stringify(stopHook(byHand)));
    assert.equal(await hookInstalled(root), true, byHand);
    assert.deepEqual(await installHook(root), { file: shared(root), changed: false, worksOnOneMachineOnly: false }, byHand);
  }
});

test("a personal hook left pointing at a factory that moved is repointed, not doubled", async () => {
  const root = await hookProject();
  await writeFile(personal(root), JSON.stringify(stopHook(OLD_FORM)));
  assert.equal(await hookInstalled(root), true);
  assert.deepEqual(await installHook(root), { file: personal(root), changed: true, replaced: OLD_FORM });
  assert.deepEqual(await stopCommands(personal(root)), [hookCommand()]);
  assert.equal((await installHook(root)).changed, false);
});

test("installing refuses to guess when a settings file is broken", async () => {
  for (const file of [shared, personal]) {
    const root = await hookProject();
    await writeFile(file(root), "{ not json");
    await assert.rejects(installHook(root), /not valid JSON/);
    assert.equal(await readFile(file(root), "utf8"), "{ not json");
  }
});

test("the dashboard sees the hook only once it is installed", async () => {
  const root = await project({ stages: [{ id: "static", checks: [pass()] }] });
  assert.equal(await hookInstalled(root), false);
  await installHook(root);
  assert.equal(await hookInstalled(root), true);
});

test("an unrelated Stop hook or a broken settings file doesn't count as installed", async () => {
  const root = await hookProject();
  for (const unrelated of ["say done", "satisfactory hook", "my-factory hook", "factory hook install", "echo hook"]) {
    await writeFile(shared(root), JSON.stringify(stopHook(unrelated)));
    await writeFile(personal(root), JSON.stringify(stopHook(unrelated)));
    assert.equal(await hookInstalled(root), false, unrelated);
  }
  await writeFile(shared(root), "{ not json");
  await writeFile(personal(root), "{ not json");
  assert.equal(await hookInstalled(root), false);
});

test("the hook runs an installed factory without letting npx download one", () => {
  assert.equal(thisMachinesFactory("/work/app/node_modules/verification-factory/bin/factory.mjs"), "npx --no verification-factory");
  assert.equal(thisMachinesFactory("/usr/local/lib/node_modules/verification-factory/bin/factory.mjs"), "npx --no verification-factory");
  assert.equal(thisMachinesFactory("/Users/me/.npm/_npx/1a2b/node_modules/verification-factory/bin/factory.mjs"), "npx verification-factory");
  assert.equal(thisMachinesFactory("/Users/me/code/verification-factory/bin/factory.mjs"), 'node "/Users/me/code/verification-factory/bin/factory.mjs"');
});
