import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { approve } from "../src/approved.mjs";
import { checkEverywhere } from "../src/hook.mjs";
import { loosenedConfig } from "../src/loosened-config.mjs";
import { whatWasLoosened } from "../src/loosened.mjs";
import { temporaryFolder } from "./helpers.mjs";

const CONFIG = {
  aliases: { "@/": "src/" },
  rules: [
    { id: "no-todo", type: "pattern", pattern: "TODO", paths: ["src"], allowIn: ["src/old"], baseline: 2, message: "Finish it or open an issue." },
    { id: "no-cli", type: "boundary", from: "src", cannotImport: ["bin", "npm:*"], message: "Pass it in instead of importing it." },
  ],
  stages: [
    { id: "lint", checks: [{ name: "budget", run: "factory check comments --max 3 src" }, { name: "lint", run: "npm run lint" }] },
    { id: "test", checks: [{ name: "tests", run: "true" }] },
  ],
  hook: { watch: ["generated"] },
};
const edited = (change) => {
  const config = structuredClone(CONFIG);
  change(config);
  return JSON.stringify(config);
};
const loosenedBy = (change) => loosenedConfig(JSON.stringify(CONFIG), edited(change)).join("; ");
const budget = (c, run) => (c.stages[0].checks[0].run = run);

test("every way to loosen the config is named", () => {
  const ways = [
    [(c) => budget(c, "factory check comments --max 5 src"), /limit of check "budget".* raised from 3 to 5/],
    [(c) => budget(c, "factory check comments --max 3 lib"), /"budget".* changed from/],
    [(c) => budget(c, "factory check comments --max 3 src || true"), /"budget".* changed from/],
    [(c) => budget(c, "factory check comments --max 5 src; true"), /"budget".* changed from/],
    [(c) => (c.stages[0].checks[1].run = "true"), /check "lint".* changed/],
    [(c) => c.stages[0].checks.pop(), /check "lint".* removed/],
    [(c) => c.stages.pop(), /check "tests" in station "test" was removed/],
    [(c) => (c.rules[0].baseline = 3), /baseline of rule "no-todo" was raised from 2 to 3/],
    [(c) => c.rules[0].allowIn.push("src/new"), /now allows src\/new/],
    [(c) => (c.rules[0].allowIn = ["src"]), /now allows src/],
    [(c) => (c.rules[0].pattern = "NEVER"), /looks for something else/],
    [(c) => (c.rules[0].paths = ["src/a"]), /no longer covers src/],
    [(c) => (c.rules[1].cannotImport = ["bin"]), /no longer covers npm:\*/],
    [(c) => (c.rules[1].from = "lib"), /looks for something else/],
    [(c) => c.rules.shift(), /rule "no-todo" was removed/],
    [(c) => (c.hook.block = false), /no longer blocks/],
    [(c) => (c.hook.maxRetries = 0), /retries were lowered from 3 to 0/],
    [(c) => (c.hook.watch = []), /no longer watches generated/],
    [(c) => (c.aliases["@/"] = "elsewhere/"), /aliases changed/],
  ];
  for (const [change, expected] of ways) assert.match(loosenedBy(change), expected, String(change));
  assert.match(loosenedConfig(JSON.stringify(CONFIG), null)[0], /was deleted/);
  assert.match(loosenedConfig(JSON.stringify(CONFIG), "{")[0], /no longer works/);
});

test("two long commands that differ only at the end are never taken for the same change", () => {
  const long = `lint ${"a".repeat(500)}`;
  assert.notEqual(loosenedBy((c) => budget(c, `${long} one`)), loosenedBy((c) => budget(c, `${long} two`)));
});

test("tightening, adding and rearranging the config is free", () => {
  const ways = [
    (c) => budget(c, "factory check comments --max 1 src"),
    (c) => budget(c, "factory check comments --max 3 src lib"),
    (c) => (c.stages[0].checks[0].name = "comments"),
    (c) => c.stages.reverse(),
    (c) => (c.stages = [{ parallel: c.stages }]),
    (c) => c.stages[1].checks.push({ name: "more", run: "npm run more" }),
    (c) => (c.rules[0].baseline = 0),
    (c) => (c.rules[0].allowIn = []),
    (c) => (c.rules[0].allowIn = ["src/old/deep"]),
    (c) => (c.rules[0].paths = ["."]),
    (c) => (c.rules[0].message = "A clearer message than before."),
    (c) => c.rules[1].cannotImport.push("test"),
    (c) => c.rules.push({ id: "new", type: "pattern", pattern: "x", message: "Do something else." }),
    (c) => (c.hook = { maxRetries: 5, watch: ["generated", "more"] }),
  ];
  for (const change of ways) assert.equal(loosenedBy(change), "", String(change));
});

const TESTS = `import { test } from "node:test";
test("adds", () => {
  const total = add(1, 2);
  assert.equal(total, 3);
});

test("takes away", () => {
  const rest = takeAway(3, 2);
  assert.equal(rest, 1);
});
`;
const git = (cwd, ...args) => {
  const ran = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
};
async function put(root, files) {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
}
const save = (root) => {
  git(root, "add", "-A");
  git(root, "commit", "-qm", "saved");
};
async function repository(files = {}, { remote = true, tests = "true" } = {}) {
  const root = await temporaryFolder("vf-loosened-");
  const config = { stages: [{ id: "all", label: "All", checks: [{ name: "code", run: "! grep -q bad a.txt" }, { name: "tests", run: tests }] }] };
  await put(root, { "factory.config.json": JSON.stringify(config), "package.json": '{"scripts":{"test":"true"}}', "a.txt": "good", ".gitignore": ".factory/\n", "test/sums.test.mjs": TESTS, ...files });
  git(root, "init", "-q");
  save(root);
  if (remote) git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}
const after = async (change) => {
  const root = await repository({}, { tests: "npm test --silent" });
  await change(root);
  return whatWasLoosened(root);
};
const rewrite = (from, to) => (root) => put(root, { "test/sums.test.mjs": TESTS.replace(from, to) });

describe("tests", { concurrency: true }, () => {
  const loosenings = {
    "deleting a test": [rewrite(/test\("takes away[^]*/, ""), /"takes away" in test\/sums.test.mjs was deleted/],
    "commenting a test out": [rewrite(/test\("takes away[^]*/, (t) => t.replace(/^/gm, "// ")), /"takes away".* was deleted/],
    "deleting a test file": [(root) => rm(join(root, "test/sums.test.mjs")), /"adds".* was deleted.*"takes away".* was deleted/],
    "deleting a test file while adding tests for something else": [
      async (root) => {
        await rm(join(root, "test/sums.test.mjs"));
        await put(root, { "test/other.test.mjs": 'test("shouts", () => {\n  const loud = shout("a");\n  assert.equal(loud, "A");\n});\ntest("whispers", () => {\n  assert.equal(whisper("A"), "a");\n});\n' });
      },
      /"adds".* was deleted.*"takes away".* was deleted/,
    ],
    "skipping a test": [rewrite('test("adds"', 'test.skip("adds"'), /"adds".* is now skipped/],
    "skipping with an option": [rewrite('"adds", ', '"adds", { skip: true }, '), /"adds".* is now skipped/],
    "skipping from inside": [rewrite("const total", "return t.skip();\n  t.skip();\n  const total"), /"adds".* is now skipped/],
    "skipping a group": [rewrite('test("adds"', 'describe.skip("all", () => {});\ntest("adds"'), /group "all".* is skipped/],
    "running one test alone": [rewrite('test("adds"', 'test.only("adds"'), /"adds".* is marked "only"/],
    "emptying a test": [rewrite("assert.equal(total, 3);", ""), /"adds".* no longer checks anything/],
    "changing the script a check runs": [(root) => put(root, { "package.json": '{"scripts":{"test":"echo fine"}}' }), /"test" script.* changed/],
  };
  for (const [name, [change, expected]] of Object.entries(loosenings)) {
    test(`${name} needs approval`, async () => assert.match((await after(change)).waiting.join("; "), expected));
  }

  const honest = {
    "renaming a test": rewrite('"adds"', '"adds two numbers"'),
    "renaming a test and changing its body": rewrite(/test\("adds[^]*?\n}\);/, 'test("adds many", () => {\n  assert.equal(add(1, 2, 3), 6);\n});'),
    "moving tests to another file": (root) => rename(join(root, "test/sums.test.mjs"), join(root, "test/maths.test.mjs")),
    "splitting a file": async (root) => {
      const [first, second] = TESTS.split('test("takes away"');
      await put(root, { "test/sums.test.mjs": first, "test/rest.test.mjs": `test("takes away"${second}` });
    },
    "putting tests in a group": rewrite(/test\("adds[^]*/, (t) => `describe("sums", () => {\n${t.replace(/^(?=.)/gm, "  ")}});\n`),
    "moving assertions into a helper": rewrite(/test\("adds[^]*?\n}\);/, 'function sumIs(total) {\n  assert.equal(add(1, 2), total);\n}\ntest("adds", () => {\n  sumIs(3);\n});'),
    "adding a test, even a skipped one": rewrite(/$/, 'test("new", () => {\n  assert.ok(1);\n});\ntest.skip("later", () => {});\n'),
    "changing what a test expects": rewrite("total, 3", "total, 4"),
    "adding a step to a script": (root) => put(root, { "package.json": '{"scripts":{"test":"true && echo more"}}' }),
    "a test that talks about skipping": rewrite("const total", 'const words = "test.skip( .only(";\n  const total'),
  };
  for (const [name, change] of Object.entries(honest)) {
    test(`${name} is free`, async () => assert.deepEqual((await after(change)).waiting, []));
  }

  test("a replaced test and changed check settings are mentioned, without needing approval", async () => {
    const root = await repository({ "tsconfig.json": "{}" });
    await put(root, { "tsconfig.json": '{"strict":false}', "test/sums.test.mjs": TESTS.replace(/test\("takes away[^]*/, 'test("doubles", () => {\n  assert.equal(double(2), 4);\n});\n') });
    const { waiting, worthKnowing } = await whatWasLoosened(root);
    assert.deepEqual(waiting, []);
    assert.match(worthKnowing.join("; "), /"takes away".* was replaced by "doubles".*tsconfig.json changed/);
  });
});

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
      save(root);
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
    save(root);
    assert.deepEqual(await stop(root), {});
    await rm(join(root, "test/new.test.mjs"));
    assert.match((await stop(root)).reason, /"new".* was deleted/);
  });

  test("without a remote, going back to a branch that lacks newer tests isn't loosening", async () => {
    const root = await repository({}, { remote: false });
    git(root, "checkout", "-qb", "feature");
    await put(root, { "test/new.test.mjs": 'test("new", () => {\n  assert.equal(1, 1);\n});\n' });
    save(root);
    assert.deepEqual(await stop(root), {});
    git(root, "checkout", "-q", "-");
    assert.deepEqual(await stop(root), {});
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
