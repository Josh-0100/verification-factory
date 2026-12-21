import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { whatWasLoosened } from "../src/loosened.mjs";
import { TESTS, git, put, repository } from "./protected-project.mjs";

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
    await git(root, "config", "core.autocrlf", "true");
    await git(root, "rm", "-rq", "--cached", ".");
    await git(root, "reset", "-q", "--hard");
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
