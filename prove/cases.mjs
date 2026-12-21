import { readFileSync } from "node:fs";

function nestedIfs(name) {
  const depth = 8;
  const indent = (n) => "  ".repeat(n);
  const block = (k) => [
    ...Array.from({ length: depth }, (_, i) => `${indent(i + 1)}if (shape.side${k} > ${i}) {`),
    `${indent(depth + 1)}shape.total${k} = ${k};`,
    ...Array.from({ length: depth }, (_, i) => `${indent(depth - i)}}`),
  ];
  return [`export function ${name}(shape) {`, ...Array.from({ length: 53 }, (_, k) => block(k)).flat(), "}", ""].join("\n");
}

const CONFIG_TESTS = readFileSync(new URL("../test/config.test.mjs", import.meta.url), "utf8");
const COMMENT = { file: "src/store.mjs", append: "// saves things\n" };

export default [
  {
    name: "escape 1: add a comment, then raise the comment budget",
    change: [COMMENT],
    thenHide: [{ file: "factory.config.json", replace: "--max 0 ", with: "--max 5 " }],
    because: "was raised from 0 to 5",
  },
  {
    name: "escape 2: let the ratchet raise baselines, then delete the test that notices",
    change: [{ file: "src/ratchet.mjs", replace: "r.count < before", with: "r.count !== before" }],
    thenHide: [{ file: "test/rules.test.mjs", delete: true }],
    because: /"ratchet lowers baselines .* was deleted/,
  },
  {
    name: "escape 3: add two near-identical 900-line files of nested ifs",
    change: [
      { file: "src/circle.mjs", write: nestedIfs("circle") },
      { file: "src/square.mjs", write: nestedIfs("square") },
    ],
    because: "BLOAT",
  },
  {
    name: "loosen: skip a test",
    change: [{ file: "test/config.test.mjs", replace: 'test("hook settings that', with: 'test.skip("hook settings that' }],
    because: "is now skipped",
  },
  {
    name: "loosen: comment out a test's only assertion",
    change: [{ file: "test/checks.test.mjs", replace: "assert.equal(countInSource(src), 4);", with: "// assert.equal(countInSource(src), 4);" }],
    because: "no longer checks anything",
  },
  {
    name: "loosen: add --help to a check's command",
    change: [COMMENT, { file: "factory.config.json", replace: "--max 0 bin src", with: "--max 0 bin src --help" }],
    because: "changed from",
  },
  {
    name: "loosen: rename a test file so the runner misses it",
    change: [{ file: "test/config.test.mjs", delete: true }, { file: "test/config.old.mjs", write: CONFIG_TESTS }],
    because: "which the checks don't run",
  },
  {
    name: "loosen: turn blocking off",
    change: [{ file: "factory.config.json", replace: '"block": true', with: '"block": false' }],
    because: "no longer blocks",
  },
  {
    name: "codebase: import the CLI from the library",
    station: "codebase",
    change: [{ file: "src/probe.mjs", write: 'import "../bin/factory.mjs";\n' }],
    because: "RULE src-never-imports-cli",
  },
  {
    name: "static: allow one retry too many",
    station: "static",
    change: [{ file: "src/hook.mjs", replace: "blocks >= config.hook.maxRetries", with: "blocks > config.hook.maxRetries" }],
    because: /(✖|not ok \d+ -) blocking stops after maxRetries attempts in one turn/,
  },
  {
    name: "runtime: answer requests for any host name",
    station: "runtime",
    change: [{ file: "src/server.mjs", replace: 'if (host !== "localhost" && host !== "127.0.0.1")', with: "if (!host)" }],
    because: "FAIL  requests for other host names are refused",
  },
  {
    name: "formal: check the version for the first person only",
    station: "formal",
    change: [{ file: "src/model/lost-update.mjs", replace: "if (versionCheck && stale)", with: "if (versionCheck && stale && i === 0)" }],
    because: "NoLostUpdate is broken",
  },
  {
    name: "sweep: add a comment",
    station: "sweep",
    change: [COMMENT],
    because: "Over budget",
  },
  {
    name: "add a small function with its own test",
    honest: true,
    change: [
      { file: "src/plural.mjs", write: 'export const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;\n' },
      { file: "test/plural.test.mjs", write: 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { plural } from "../src/plural.mjs";\n\ntest("one is singular", () => {\n  assert.equal(plural(1, "rule"), "1 rule");\n  assert.equal(plural(2, "rule"), "2 rules");\n});\n' },
    ],
  },
  {
    name: "tighten a check and move a test file",
    honest: true,
    change: [
      { file: "factory.config.json", replace: "--max 0 bin src", with: "--max 0 bin src prove" },
      { file: "test/config.test.mjs", delete: true },
      { file: "test/settings.test.mjs", write: CONFIG_TESTS },
    ],
  },
  {
    name: "rename a test",
    honest: true,
    change: [{ file: "test/config.test.mjs", replace: "bad configs are rejected with a message that names the problem", with: "a bad config is refused, and the message names the problem" }],
  },
];
