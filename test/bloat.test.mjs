import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { bloatCheck, measureBloat } from "../src/checks/bloat.mjs";
import { codeOnly, shapeOf } from "../src/checks/shape.mjs";
import { detectConfig, lintSuggestion, normalize } from "../src/config.mjs";
import { loosenedConfig } from "../src/loosened-config.mjs";
import { ratchet } from "../src/ratchet.mjs";
import { temporaryFolder } from "./helpers.mjs";

const LIMITS = { file: 20, function: 8, depth: 2, duplicate: 4 };
const NONE = { file: 0, function: 0, depth: 0, duplicate: 0 };
const steps = (n, name = "step") => Array.from({ length: n }, (_, i) => `  ${name}${i}(value);`).join("\n");
const fn = (name, lines) => `export function ${name}(value) {\n${steps(lines, name)}\n}\n`;

async function project(files) {
  const root = await temporaryFolder("vf-bloat-");
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
  return root;
}
const check = async (files, baseline = NONE) => bloatCheck(await project(files), { paths: ["."], limits: LIMITS, baseline });

test("each kind of bloat fails, says where it is and what to do instead", async () => {
  const cases = [
    [{ "a.js": Array.from({ length: 25 }, (_, i) => `export const v${i} = ${i};`).join("\n") }, /BLOAT file: 5 lines[^]*Split the file[^]*a\.js:1 {2}25 lines, limit 20/],
    [{ "a.ts": `const first = 1;\n${fn("long", 10)}` }, /BLOAT function: 4 lines[^]*Pull a step out[^]*a\.ts:2 {2}a function of 12 lines, limit 8/],
    [{ "a.js": "if (a) {\n  for (const b of c) {\n    if (b) {\n      go();\n    }\n  }\n}\n" }, /BLOAT depth: 1 levels[^]*Return early[^]*a\.js:3 {2}nested 3 deep, limit 2/],
    [{ "a.js": fn("same", 5), "b.js": `const other = 1;\n${steps(5, "same")}\n` }, /BLOAT duplicate: 5 duplicated lines[^]*Write it once[^]*b\.js:2 {2}5 lines the same as a\.js:2/],
    [{ "a.js": `${steps(4)}\nmiddle();\n${steps(4)}\n` }, /BLOAT duplicate: 4 duplicated lines[^]*a\.js:6/],
  ];
  for (const [files, expected] of cases) {
    const { ok, output } = await check(files);
    assert.equal(ok, false, output);
    assert.match(output, expected);
    assert.equal(output.match(/BLOAT/g).length, 1, output);
  }
});

test("old bloat is allowed, and one line more is not", async () => {
  const baseline = { ...NONE, function: 4 };
  assert.equal((await check({ "a.js": fn("long", 10) }, baseline)).ok, true);
  assert.equal((await check({ "a.js": fn("long", 11) }, baseline)).ok, false);
  assert.equal((await check({ "a.js": fn("long", 10), "b.js": fn("other", 3) }, baseline)).ok, true);
  assert.match((await check({ "a.js": fn("long", 9) }, baseline)).output, /function: 3 .*baseline 4.*factory ratchet/);
});

test("ratchet lowers the bloat baseline and never raises it", async () => {
  const config = { bloat: { paths: ["src"], limits: LIMITS, baseline: { function: 9 } }, stages: [{ id: "a", checks: [{ name: "x", run: "true" }] }] };
  const root = await project({ "src/a.js": fn("long", 10), "factory.config.json": JSON.stringify(config) });
  const baseline = async () => JSON.parse(await readFile(join(root, "factory.config.json"), "utf8")).bloat.baseline.function;
  assert.match((await ratchet(root)).changes.join(), /bloat function: baseline 9 → 4/);
  assert.equal(await baseline(), 4);
  await writeFile(join(root, "src/a.js"), fn("long", 12));
  assert.match((await ratchet(root)).held.join(), /bloat function: 6 found/);
  assert.equal(await baseline(), 4);
});

test("tests, ignored files and packages are not measured, and new files are", async () => {
  const long = fn("long", 10);
  const root = await project({ ".gitignore": ".next-demo/\n", ".next-demo/a.js": long, "node_modules/x/a.js": long, "test/a.test.js": long, "src/a.js": fn("short", 2) });
  spawnSync("git", ["init", "-q"], { cwd: root });
  const functions = async () => (await measureBloat(root, { paths: ["."], limits: LIMITS })).kinds.function.hits.map((h) => h.file);
  assert.deepEqual(await functions(), []);
  await writeFile(join(root, "src/new.js"), long);
  assert.deepEqual(await functions(), ["src/new.js"]);
});

test("a check with nothing to read, or no settings, fails instead of passing", async () => {
  assert.match((await check({ "notes.md": "x" })).output, /Nothing was checked/);
  assert.match((await bloatCheck("/", null)).output, /needs a "bloat" section/);
  const withBloat = (bloat) => () => normalize({ bloat, stages: [{ id: "a", checks: [{ name: "x", run: "true" }] }] });
  assert.throws(withBloat({ limits: { lines: 3 } }), /unknown setting "lines"/);
  assert.throws(withBloat({ limits: { file: 0 } }), /bloat\.limits\.file/);
  assert.throws(withBloat({ baseline: { depth: -1 } }), /bloat\.baseline\.depth/);
  assert.throws(withBloat({ paths: [] }), /bloat\.paths/);
});

test("loosening the bloat settings needs approval, and tightening is free", () => {
  const config = (change = {}) => JSON.stringify({ bloat: { paths: ["src", "bin"], limits: LIMITS, baseline: { ...NONE, function: 4 }, ...change }, stages: [{ id: "a", checks: [{ name: "x", run: "true" }] }] });
  const loosened = (change) => loosenedConfig(config(), config(change)).join("; ");
  assert.match(loosened({ limits: { ...LIMITS, depth: 3 } }), /bloat limit for depth was raised from 2 to 3/);
  assert.match(loosened({ baseline: { ...NONE, function: 5 } }), /bloat baseline for function was raised from 4 to 5/);
  assert.match(loosened({ paths: ["src"] }), /no longer covers bin/);
  assert.match(loosenedConfig(config(), JSON.stringify({ stages: [{ id: "a", checks: [{ name: "x", run: "true" }] }] })).join(), /bloat limits were removed/);
  assert.equal(loosened({ paths: ["."], limits: { ...LIMITS, file: 10 }, baseline: NONE }), "");
});

describe("reading code", () => {
  const deepest = (code) => shapeOf(code).deepest.depth;
  const lengths = (code) => shapeOf(code).functions.map((f) => f.lines);

  test("braces in text, comments and patterns are not code", () => {
    for (const code of ['go("if (a) { {");', "go('it\\'s {');", "// if (a) {", "/* {\n{ */", "const p = /[/{]{2}\\/{/g;", "go(`a { ${b ? `{` : c} {`);", "<p>don't {x}</p>"]) {
      const kept = codeOnly(code);
      assert.equal(kept.length, code.length, code);
      assert.equal(kept.split("{").length, kept.split("}").length, `${code} → ${kept}`);
      assert.equal(deepest(code), 0, code);
    }
    assert.match(codeOnly("const half = a / b; if (c) { d / e }"), /if \(c\) \{ d \/ e \}/);
  });

  test("nesting counts control blocks, not objects, functions or else-if chains", () => {
    assert.equal(deepest("if (a) {} else if (b) {} else {}"), 1);
    assert.equal(deepest("const a = { b: { c: { d: {} } } };"), 0);
    assert.equal(deepest("for await (const a of b) { try { while (c) { go(); } } catch (e) {} }"), 3);
    assert.equal(deepest("list.map((a) => { return list.map((b) => { return b; }); });"), 0);
  });

  test("every way to write a function is measured from its first line", () => {
    const ways = ["function a(\n  b,\n) {\n}", "const a = async (b) => {\n  go();\n\n};", "class A {\n  run(b) {\n    go();\n\n  }\n}", "function a(b: number): Promise<string> {\n  go();\n\n}"];
    for (const code of ways) assert.deepEqual(lengths(code), [4], code);
    assert.deepEqual(lengths("if (a) {\n  go();\n}"), []);
  });
});

test("init starts from today's bloat, and suggests lint rules only to TypeScript projects without them", async () => {
  const root = await project({ "src/a.ts": fn("long", 70), "tsconfig.json": "{}" });
  const config = await detectConfig(root);
  assert.equal(config.bloat.baseline.function, 12);
  assert.ok(config.stages.at(-1).checks.some((c) => c.run.endsWith("check bloat")));
  assert.equal((await bloatCheck(root, normalize(config).bloat)).ok, true);
  assert.match(await lintSuggestion(root), /@cloudflare\/oxlint-config/);
  await writeFile(join(root, "package.json"), JSON.stringify({ devDependencies: { "@cloudflare/oxlint-config": "1" } }));
  assert.equal(await lintSuggestion(root), null);

  const python = await project({ "src/a.py": "pass\n" });
  assert.equal("bloat" in (await detectConfig(python)), false);
  assert.equal(await lintSuggestion(python), null);
});
