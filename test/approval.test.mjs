import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { approve } from "../src/approved.mjs";
import { checkEverywhere } from "../src/hook.mjs";
import { whatWasLoosened } from "../src/loosened.mjs";
import { temporaryFolder } from "./helpers.mjs";
import { TESTS, git, put, repository, save } from "./protected-project.mjs";

const stop = (root, sentBack = false) => checkEverywhere(root, { cwd: root, session_id: "s", stop_hook_active: sentBack });
const loosen = (root) => put(root, { "test/sums.test.mjs": "" });

describe("the hook", { concurrency: true }, () => {
  test("sends Claude back once, then tells the user at every stop until it is undone", async () => {
    const root = await repository();
    await loosen(root);
    const first = await stop(root);
    assert.equal(first.decision, "block");
    assert.match(first.reason, /the checks were loosened:\n- test "adds"[^]*Undo this/);
    for (const sentBack of [true, false, false]) {
      const next = await stop(root, sentBack);
      assert.equal(next.decision, undefined);
      assert.match(next.systemMessage, /NEEDS APPROVAL[^]*"adds"[^]*factory approve/);
    }
    await put(root, { "test/sums.test.mjs": TESTS });
    assert.deepEqual(await stop(root), {});
    await loosen(root);
    assert.equal((await stop(root)).decision, "block");
  });

  test("committing doesn't get round it, with a remote or without", async () => {
    for (const remote of [true, false]) {
      const root = await repository({}, { remote });
      assert.deepEqual(await stop(root), {});
      await loosen(root);
      await save(root);
      assert.equal((await stop(root)).decision, "block");
      assert.match((await stop(root)).systemMessage, /NEEDS APPROVAL/);
    }
  });

  test("approval covers exactly what was shown, and nothing more", async () => {
    const root = await repository();
    await put(root, { "test/sums.test.mjs": TESTS.replace(/test\("takes away[^]*/, "") });
    await approve(root, (await whatWasLoosened(root)).waiting);
    assert.deepEqual(await stop(root), {});
    await loosen(root);
    const { reason } = await stop(root);
    assert.match(reason, /"adds"/);
    assert.doesNotMatch(reason, /takes away/);
  });

  test("without a remote, tests committed since become part of what is protected", async () => {
    const root = await repository({}, { remote: false });
    await put(root, { "test/new.test.mjs": 'test("new", () => {\n  assert.equal(1, 1);\n});\n' });
    await save(root);
    assert.deepEqual(await stop(root), {});
    await rm(join(root, "test/new.test.mjs"));
    assert.match((await stop(root)).reason, /"new".* was deleted/);
  });

  test("without a remote, going back to a branch that lacks newer tests isn't loosening", async () => {
    const root = await repository({}, { remote: false });
    await git(root, "checkout", "-qb", "feature");
    await put(root, { "test/new.test.mjs": 'test("new", () => {\n  assert.equal(1, 1);\n});\n' });
    await save(root);
    assert.deepEqual(await stop(root), {});
    await git(root, "checkout", "-q", "-");
    assert.deepEqual(await stop(root), {});
  });

  const withPattern = (pattern, baseline = 0) => ({ "factory.config.json": JSON.stringify({ rules: [{ id: "no-todo", type: "pattern", pattern, baseline, message: "Finish it instead." }], stages: [{ id: "all", checks: [{ name: "a", run: "true" }] }] }) });

  test("approving one change to a rule doesn't approve the next", async () => {
    const root = await repository(withPattern("TODO"));
    await put(root, withPattern("TODO|FIXME"));
    await approve(root, (await whatWasLoosened(root)).waiting);
    assert.deepEqual((await whatWasLoosened(root)).waiting, []);
    await put(root, withPattern("(?!)"));
    assert.match((await stop(root)).reason, /looks for "\(\?!\)" instead of "TODO"/);
  });

  test("an approval ends once the change is undone or becomes the approved version", async () => {
    for (const remote of [true, false]) {
      const root = await repository(withPattern("TODO"), { remote });
      const again = async () => {
        await put(root, withPattern("TODO", 5));
        return (await whatWasLoosened(root)).waiting;
      };
      await stop(root);
      await approve(root, await again());
      await put(root, withPattern("TODO"));
      assert.deepEqual(await stop(root), {});
      assert.equal((await again()).length, 1);
      await approve(root, await again());
      await save(root);
      if (remote) await git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
      assert.deepEqual(await stop(root), {});
      await put(root, withPattern("TODO"));
      await save(root);
      if (remote) await git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
      await stop(root);
      await stop(root);
      assert.equal((await again()).length, 1);
    }
  });

  test("an approval ends when the main branch takes the change and later drops it, even if nobody looked in between", async () => {
    const root = await repository(withPattern("TODO"));
    const merge = async (files) => {
      await put(root, files);
      await save(root);
      await git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    };
    await put(root, withPattern("TODO", 5));
    await approve(root, (await whatWasLoosened(root)).waiting);
    await git(root, "stash", "-q");
    await merge({ "b.txt": "more" });
    await git(root, "stash", "pop", "-q");
    assert.deepEqual((await whatWasLoosened(root)).waiting, []);
    await merge(withPattern("TODO", 5));
    await merge(withPattern("TODO"));
    await put(root, withPattern("TODO", 5));
    assert.equal((await whatWasLoosened(root)).waiting.length, 1);
  });

  test("without a remote, amending the approved commit doesn't get round it", async () => {
    for (const commits of [1, 2]) {
      const root = await repository({}, { remote: false });
      if (commits === 2) {
        await put(root, { "a.txt": "good again" });
        await save(root);
      }
      assert.deepEqual(await stop(root), {});
      await loosen(root);
      await git(root, "add", "-A");
      await git(root, "commit", "-q", "--amend", "-m", "amended");
      assert.match((await stop(root)).reason, /"adds".* was deleted/);
    }
  });

  test("without a remote, a stray file doesn't stop new tests from being protected", async () => {
    const root = await repository({}, { remote: false });
    await stop(root);
    await put(root, { "notes.txt": "mine", "test/new.test.mjs": 'test("new", () => {\n  assert.equal(1, 1);\n});\n' });
    await git(root, "add", "test");
    await git(root, "commit", "-qm", "new test");
    assert.deepEqual(await stop(root), {});
    await rm(join(root, "test/new.test.mjs"));
    assert.match((await stop(root)).reason, /"new".* was deleted/);
  });

  test("without a remote, each branch and worktree keeps its own approved version", async () => {
    const root = await repository({}, { remote: false });
    await stop(root);
    const tree = join(await temporaryFolder("vf-tree-"), "feature");
    await git(root, "worktree", "add", "-q", tree, "-b", "feature");
    await put(tree, { "test/new.test.mjs": 'test("new", () => {\n  assert.equal(1, 1);\n});\n' });
    await save(tree);
    assert.deepEqual(await stop(tree), {});
    await put(root, { "b.txt": "more" });
    await save(root);
    assert.deepEqual(await stop(root), {});
    await rm(join(tree, "test/new.test.mjs"));
    assert.match((await stop(tree)).reason, /"new".* was deleted/);
    await loosen(root);
    await save(root);
    await git(root, "checkout", "-qb", "fresh-start");
    assert.match((await stop(root)).reason, /"adds".* was deleted/);
  });

  test("without a remote, a lost approved version is reported until the user approves", async () => {
    const root = await repository({}, { remote: false });
    await stop(root);
    await loosen(root);
    await git(root, "add", "-A");
    await git(root, "commit", "-q", "--amend", "-m", "amended");
    await git(root, "reflog", "expire", "--expire=now", "--all");
    await git(root, "gc", "-q", "--prune=now");
    assert.match((await stop(root)).reason, /is gone from git/);
    const { waiting } = await whatWasLoosened(root);
    assert.equal(waiting.length, 1);
    await approve(root, waiting);
    assert.deepEqual((await whatWasLoosened(root)).waiting, []);
  });

  test("failing code and a loosened check are both in the message", async () => {
    const root = await repository();
    await put(root, { "a.txt": "bad" });
    await loosen(root);
    assert.match((await stop(root)).reason, /were loosened[^]*"code" exited with code 1[^]*Do not weaken/);
  });

  test("deleting the config, or turning blocking off, sends Claude back", async () => {
    const root = await repository();
    const config = JSON.parse(await readFile(join(root, "factory.config.json"), "utf8"));
    await put(root, { "factory.config.json": JSON.stringify({ ...config, hook: { block: false } }) });
    assert.match((await stop(root)).reason, /no longer blocks/);
    await rm(join(root, "factory.config.json"));
    assert.match((await stop(root)).reason, /was deleted, so nothing is checked/);
    assert.match((await stop(root)).systemMessage, /NOT CHECKED[^]*NEEDS APPROVAL/);
  });

  test("a change to a test setting is mentioned once", async () => {
    const root = await repository({ "tsconfig.json": "{}" });
    await put(root, { "tsconfig.json": "{ }" });
    assert.match((await stop(root)).systemMessage, /tsconfig.json changed/);
    assert.deepEqual(await stop(root), {});
  });
});

test("the commands show what was loosened, and refuse to approve without a person", async () => {
  const root = await repository();
  const factory = (...args) => spawnSync(process.execPath, [join(import.meta.dirname, "..", "bin", "factory.mjs"), ...args], { cwd: root, input: "approve\n", encoding: "utf8" });
  assert.equal(factory("check", "loosened").status, 0);
  await loosen(root);
  assert.equal(factory("check", "loosened").status, 1);
  assert.match(factory("run").stdout, /NEEDS APPROVAL/);
  const refused = factory("approve");
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /"adds"[^]*Not approved/);
  assert.equal((await whatWasLoosened(root)).waiting.length, 2);
});
