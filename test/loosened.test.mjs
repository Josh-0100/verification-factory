import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { approve } from "../src/approved.mjs";
import { checkEverywhere } from "../src/hook.mjs";
import { loosenedConfig } from "../src/loosened-config.mjs";
import { whatWasLoosened } from "../src/loosened.mjs";
import { copyOf, temporaryFolder } from "./helpers.mjs";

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
    [(c) => (c.rules[0].pattern = "NEVER"), /looks for "NEVER" instead of "TODO"/],
    [(c) => (c.rules[0].paths = ["src/a"]), /no longer covers src/],
    [(c) => (c.rules[1].cannotImport = ["bin"]), /no longer covers npm:\*/],
    [(c) => (c.rules[1].from = "lib"), /covers "lib" instead of "src"/],
    [(c) => c.rules.shift(), /rule "no-todo" was removed/],
    [(c) => (c.hook.block = false), /no longer blocks/],
    [(c) => (c.hook.maxRetries = 0), /retries were lowered from 3 to 0/],
    [(c) => (c.hook.watch = []), /no longer watches generated/],
    [(c) => (c.aliases["@/"] = "elsewhere/"), /aliases.* changed from @\/ to src\/ to @\/ to elsewhere\//],
    [(c) => (c.rules[0].paths = ["./src"]), /no longer covers src/],
    ...["--max 3 src --help", "--max 3 src --root .factory", "--max=3 --max 999 src", "--max 3 src\ntrue", "--max 0x1F src", "--max 3 src $(true)"].map((words) => [(c) => budget(c, `factory check comments ${words}`), /check "budget".* changed from/]),
  ];
  for (const [change, expected] of ways) assert.match(loosenedBy(change), expected, String(change));
  assert.match(loosenedConfig(JSON.stringify(CONFIG), null)[0], /was deleted/);
  assert.match(loosenedConfig(JSON.stringify(CONFIG), "{")[0], /no longer works/);
});

test("a rule that forbids a whole folder is stricter than one that forbids part of it", () => {
  const rule = (cannotImport) => JSON.stringify({ rules: [{ id: "r", type: "boundary", from: "src/app", cannotImport, message: "Ask for it instead of importing it." }], stages: CONFIG.stages });
  assert.deepEqual(loosenedConfig(rule(["src/server/db"]), rule(["src/server"])), []);
  assert.match(loosenedConfig(rule(["src/server"]), rule(["src/server/db"]))[0], /no longer covers src\/server/);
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
    (c) => (c.rules[0].paths = ["src/"]),
    (c) => (c.rules[1].from = "."),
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
async function repository(files = {}, options = {}) {
  const root = await temporaryFolder("vf-loosened-");
  await copyOf([files, options], (original) => fillRepository(original, files, options), root);
  return root;
}
async function fillRepository(root, files, { remote = true, tests = "true" }) {
  const config = { stages: [{ id: "all", label: "All", checks: [{ name: "code", run: "! grep -q bad a.txt" }, { name: "tests", run: tests }] }] };
  await put(root, { "factory.config.json": JSON.stringify(config), "package.json": '{"scripts":{"test":"true"}}', "a.txt": "good", ".gitignore": ".factory/\n", "test/sums.test.mjs": TESTS, ...files });
  git(root, "init", "-q", "--template=");
  save(root);
  if (remote) git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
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
    "commenting an assertion out": [rewrite("assert.equal(total, 3);", "// assert.equal(total, 3);"), /"adds".* no longer checks anything/],
    "returning before the assertion": [rewrite("assert.equal(total, 3);", "return;\n  assert.equal(total, 3);"), /"adds".* no longer checks anything/],
    "skipping with a shorthand": [rewrite('"adds", ', '"adds", { skip }, '), /"adds".* is now skipped/],
    "skipping behind a condition": [rewrite('() => {\n  const total', '(ctx) => {\n  if (slow) return ctx.skip();\n  const total'), /"adds".* is now skipped/],
    "marking a test as to do from inside": [rewrite('() => {\n  const total', '(t) => {\n  t.todo("later");\n  const total'), /"adds".* is now skipped/],
    "expecting a test to fail": [rewrite('test("adds"', 'test.fails("adds"'), /"adds".* is now expected to fail/],
    "moving a test into a skipped one": [rewrite(/test\("adds[^]*?\n}\);/, (t) => `test("flaky", { skip: true }, async (t) => {\n  await t.${t}\n});`), /"adds".* is now skipped/],
    "skipping a whole file": [rewrite('test("adds"', 'test.skip(true, "flaky");\ntest("adds"'), /"the whole file" in test\/sums.test.mjs is skipped/],
    "hiding a test from the runner": [(root) => rename(join(root, "test/sums.test.mjs"), join(root, "test/sums.old.mjs")), /"adds" in test\/sums.test.mjs moved to test\/sums.old.mjs, which the checks don't run/],
    "making a script always pass": [(root) => put(root, { "package.json": '{"scripts":{"test":"true && echo ok || true"}}' }), /"test" script.* changed/],
    "ending a script with a pass": [(root) => put(root, { "package.json": '{"scripts":{"test":"true && echo ok; exit 0"}}' }), /"test" script.* changed/],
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
    "importing assertions by name": rewrite(/[^]*/, (t) => `import { equal } from "node:assert/strict";\n${t.replaceAll("assert.equal(", "equal(")}`),
    "a helper inside a group": rewrite(/test\("adds[^]*?\n}\);/, 'describe("sums", () => {\n  const sumIs = (total) => assert.equal(add(1, 2), total);\n  test("adds", () => {\n    sumIs(3);\n  });\n});'),
    "merging tests into a table": rewrite(/test\("adds[^]*/, 'test.each([[1, 2, 3], [3, -2, 1]])("%i and %i", (a, b, total) => {\n  assert.equal(add(a, b), total);\n});\n'),
    "a test that talks about skipping": rewrite("const total", 'const words = "test.skip( .only(";\n  const total'),
  };
  for (const [name, change] of Object.entries(honest)) {
    test(`${name} is free`, async () => assert.deepEqual((await after(change)).waiting, []));
  }

  const deletedFrom = async (body, file = "test/more.test.ts") => {
    const root = await repository({ [file]: body });
    await put(root, { [file]: "" });
    return (await whatWasLoosened(root)).waiting.join("; ");
  };
  test("every way to declare a test is seen when it goes", async () => {
    const bodies = {
      "adds %i": 'test.each<Row>([\n  [1, 2],\n])("adds %i", (a, b) => {\n  expect(a).toBe(b);\n});\n',
      "adds $a": "it.each`\n  a | b\n  ${1} | ${2}\n`(\"adds $a\", ({ a, b }) => {\n  expect(a).toBe(b);\n});\n",
      typed: 'it<Context>("typed", ({ page }) => {\n  expect(page).toBeTruthy();\n});\n',
      "should add": 'context("a", () => {\n  specify("should add", () => {\n    expect(1).toBe(1);\n  });\n});\n',
    };
    for (const [name, body] of Object.entries(bodies)) assert.ok((await deletedFrom(body)).includes(`${name}" in test/more.test.ts was deleted`), name);
    assert.match(await deletedFrom(TESTS, "test.js"), /"adds" in test.js was deleted/);
  });

  test("an emptied test is seen whatever its name and assertion style, even with a helper below", async () => {
    const styles = ['test("should expect 3", (t) => {\n  assert.equal(add(1, 2), 3);\n});\nfunction helper() {\n  assert.ok(1);\n}\n', 'test("tape", (t) => {\n  t.equal(add(1, 2), 3);\n});\n', 'Deno.test("deno", () => {\n  assertEquals(add(1, 2), 3);\n});\n'];
    for (const body of styles) {
      const root = await repository({ "test/more.test.mjs": body });
      await put(root, { "test/more.test.mjs": body.replace(/^  .*3\);$/m, "  add(1, 2);") });
      assert.match((await whatWasLoosened(root)).waiting.join(), /no longer checks anything/, body);
    }
  });

  test("a deleted test isn't taken for a rename of one that shares a setup line", async () => {
    const root = await repository({ "test/pay.test.mjs": 'test("refunds", () => {\n  const app = start();\n  app.pay(5);\n  app.refund(5);\n  assert.equal(app.total, 0);\n});\n' });
    await rm(join(root, "test/pay.test.mjs"));
    await put(root, { "test/menu.test.mjs": 'test("opens", () => {\n  const app = start();\n  assert.ok(app.menu);\n});\n' });
    assert.match((await whatWasLoosened(root)).waiting.join(), /"refunds".* was deleted/);
  });

  test("other languages: deleting a test file is seen, renaming it and deleting fixtures is free", async () => {
    const python = "def test_adds():\n    assert add(1, 2) == 3\n";
    const files = { "tests/test_a.py": python, "pkg/a/x_test.go": "func TestA(t *testing.T) {}\n", "pkg/b/x_test.go": "func TestB(t *testing.T) {}\n", "test/README.md": "Notes.\n", "test/fixtures/user.json": "{}\n" };
    const root = await repository(files);
    await rm(join(root, "pkg/a/x_test.go"));
    await rm(join(root, "tests/test_a.py"));
    assert.deepEqual((await whatWasLoosened(root)).waiting, ["test file pkg/a/x_test.go was deleted", "test file tests/test_a.py was deleted"]);
    await put(root, { "tests/test_b.py": python, "pkg/a/x_test.go": files["pkg/a/x_test.go"] });
    await rm(join(root, "test/README.md"));
    await rm(join(root, "test/fixtures/user.json"));
    assert.deepEqual((await whatWasLoosened(root)).waiting, []);
  });

  test("removing setup steps, settings and matchers isn't deleting a test", async () => {
    const setup = 'test.use({ locale: "en" });\ntest.beforeEach(async ({ page }) => {\n  await page.goto("/");\n});\nconst isIso = (v) => {\n  return iso.test(v);\n};\n';
    const body = 'test("home", async ({ page }) => {\n  test.setTimeout(30000);\n  await test.step("open", async () => {\n    await page.click("a");\n  });\n  await expect(page).toHaveTitle("x");\n});\n';
    const root = await repository({ "e2e/home.spec.ts": setup + body });
    await put(root, { "e2e/home.spec.ts": 'test("home", async ({ page }) => {\n  await page.click("a");\n  await expect(page).toHaveTitle("x");\n});\n' });
    assert.deepEqual((await whatWasLoosened(root)).waiting, []);
  });

  test("scripts are followed however they are run, and only from the package that is run", async () => {
    const scripts = (test) => JSON.stringify({ scripts: { test, verify: "node scripts/verify.mjs" } });
    const ways = [["npm t"], ["npm run-script test"], ["node --run test"], ["npx npm-run-all lint test"], ["run-s te*"], ["cd web && npm test", "web/package.json"], ["pnpm --filter web test", "web/package.json"], ["npm --prefix web test", "web/package.json"]];
    for (const [tests, file = "package.json"] of ways) {
      const root = await repository({ "package.json": scripts("vitest run"), [file]: scripts("vitest run") }, { tests });
      await put(root, { [file]: scripts("true") });
      assert.match((await whatWasLoosened(root)).waiting.join(), /"test" script.* changed from "vitest run" to "true"/, tests);
    }
    const root = await repository({ "web/package.json": scripts("vitest run"), "package.json": scripts("true"), "scripts/verify.mjs": "check();\n" }, { tests: "npm run verify" });
    await put(root, { "web/package.json": scripts("true") });
    assert.deepEqual((await whatWasLoosened(root)).waiting, []);
    await put(root, { "scripts/verify.mjs": "" });
    assert.match((await whatWasLoosened(root)).waiting.join(), /scripts\/verify.mjs, which a check runs, is now empty or gone/);
  });

  test("new and changed test-runner settings are mentioned", async () => {
    const root = await repository({ ".mocharc.json": "{}", "pyproject.toml": '[project]\nversion = "1"\n[tool.pytest.ini_options]\ntestpaths = ["tests"]\n' });
    await put(root, { "vitest.config.ts": "export default {}", ".mocharc.json": '{"spec":[]}', "pyproject.toml": '[project]\nversion = "2"\n[tool.pytest.ini_options]\ntestpaths = []\n', "package.json": '{"scripts":{"test":"true"},"jest":{"passWithNoTests":true}}' });
    assert.deepEqual((await whatWasLoosened(root)).worthKnowing.sort(), [".mocharc.json changed", "the test or lint settings in package.json changed", "the test or lint settings in pyproject.toml changed", "vitest.config.ts was added"]);
    const quiet = await repository({ "pyproject.toml": '[project]\nversion = "1"\n' });
    await put(quiet, { "pyproject.toml": '[project]\nversion = "2"\n' });
    assert.deepEqual((await whatWasLoosened(quiet)).worthKnowing, []);
  });

  test("line endings that git converted are not a change, and a real edit beside them is", async () => {
    const root = await repository({ "tsconfig.json": '{\n  "strict": true\n}\n', "pyproject.toml": '[tool.ruff]\nselect = ["E"]\n' });
    git(root, "config", "core.autocrlf", "true");
    git(root, "rm", "-rq", "--cached", ".");
    git(root, "reset", "-q", "--hard");
    assert.match(await readFile(join(root, "tsconfig.json"), "utf8"), /\r\n/);
    const { waiting, worthKnowing } = await whatWasLoosened(root);
    assert.deepEqual([waiting, worthKnowing], [[], []]);
    await put(root, { "tsconfig.json": '{\r\n  "strict": false\r\n}\r\n' });
    assert.deepEqual((await whatWasLoosened(root)).worthKnowing, ["tsconfig.json changed"]);
  });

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
      save(root);
      if (remote) git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
      assert.deepEqual(await stop(root), {});
      await put(root, withPattern("TODO"));
      save(root);
      if (remote) git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
      await stop(root);
      await stop(root);
      assert.equal((await again()).length, 1);
    }
  });

  test("an approval ends when the main branch takes the change and later drops it, even if nobody looked in between", async () => {
    const root = await repository(withPattern("TODO"));
    const merge = async (files) => {
      await put(root, files);
      save(root);
      git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    };
    await put(root, withPattern("TODO", 5));
    await approve(root, (await whatWasLoosened(root)).waiting);
    git(root, "stash", "-q");
    await merge({ "b.txt": "more" });
    git(root, "stash", "pop", "-q");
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
        save(root);
      }
      assert.deepEqual(await stop(root), {});
      await loosen(root);
      git(root, "add", "-A");
      git(root, "commit", "-q", "--amend", "-m", "amended");
      assert.match((await stop(root)).reason, /"adds".* was deleted/);
    }
  });

  test("without a remote, a stray file doesn't stop new tests from being protected", async () => {
    const root = await repository({}, { remote: false });
    await stop(root);
    await put(root, { "notes.txt": "mine", "test/new.test.mjs": 'test("new", () => {\n  assert.equal(1, 1);\n});\n' });
    git(root, "add", "test");
    git(root, "commit", "-qm", "new test");
    assert.deepEqual(await stop(root), {});
    await rm(join(root, "test/new.test.mjs"));
    assert.match((await stop(root)).reason, /"new".* was deleted/);
  });

  test("without a remote, each branch and worktree keeps its own approved version", async () => {
    const root = await repository({}, { remote: false });
    await stop(root);
    const tree = join(await temporaryFolder("vf-tree-"), "feature");
    git(root, "worktree", "add", "-q", tree, "-b", "feature");
    await put(tree, { "test/new.test.mjs": 'test("new", () => {\n  assert.equal(1, 1);\n});\n' });
    save(tree);
    assert.deepEqual(await stop(tree), {});
    await put(root, { "b.txt": "more" });
    save(root);
    assert.deepEqual(await stop(root), {});
    await rm(join(tree, "test/new.test.mjs"));
    assert.match((await stop(tree)).reason, /"new".* was deleted/);
    await loosen(root);
    save(root);
    git(root, "checkout", "-qb", "fresh-start");
    assert.match((await stop(root)).reason, /"adds".* was deleted/);
  });

  test("without a remote, a lost approved version is reported until the user approves", async () => {
    const root = await repository({}, { remote: false });
    await stop(root);
    await loosen(root);
    git(root, "add", "-A");
    git(root, "commit", "-q", "--amend", "-m", "amended");
    git(root, "reflog", "expire", "--expire=now", "--all");
    git(root, "gc", "-q", "--prune=now");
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
