import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../src/config.mjs";
import { failureBlocks } from "../src/failure.mjs";
import { handleStop } from "../src/hook.mjs";
import { failureSummary, runPipeline } from "../src/runner.mjs";
import { project, fail } from "./helpers.mjs";

const MESSAGE_LIMIT = 10000;
const passing = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `ok ${from + i} - a passing case\n  ---\n  duration_ms: 0.1\n  ...`).join("\n");
const TAP = `TAP version 13\n${passing(1, 5)}\nnot ok 6 - totals add up\n  ---\n  location: 'test/sum.test.mjs:12:1'\n  error: |-\n    4 !== 5\n  ...\n${passing(7, 400)}\n# fail 1\n`;

async function messageFor(files, stages) {
  const root = await project({ stages }, files);
  const r = await handleStop(root, {});
  assert.equal(r.action, "block");
  return { root, text: r.reason, run: r.run };
}
const printing = (file, name = "tests") => ({ name, run: `cat ${file}; exit 1` });

test("the message names a failing test even when hundreds of passing ones follow it", async () => {
  const { text } = await messageFor({ "out.txt": TAP }, [{ id: "static", checks: [printing("out.txt")] }]);
  assert.match(text, /not ok 6 - totals add up/);
  assert.match(text, /test\/sum\.test\.mjs:12:1/);
  assert.match(text, /4 !== 5/);
  assert.match(text, /Do not weaken, skip or delete the check/);
});

test("the message gives the command to rerun and a log holding the complete output", async () => {
  const { root, text } = await messageFor({ "out.txt": TAP }, [{ id: "static", checks: [printing("out.txt")] }]);
  assert.match(text, /cat out\.txt; exit 1/);
  const [log] = text.match(/\.factory\/runs\/\S+\.log/);
  assert.equal(await readFile(join(root, log), "utf8"), TAP);
});

test("every station that failed is reported, in the message and in the notice", async () => {
  const stages = [{ parallel: [{ id: "one", label: "Station one", checks: [printing("one.txt", "first")] }, { id: "two", label: "Station two", checks: [printing("two.txt", "second")] }] }];
  const { root, text } = await messageFor({ "one.txt": "fault A", "two.txt": "fault B" }, stages);
  for (const part of ["Station one", "fault A", "Station two", "fault B"]) assert.ok(text.includes(part), `missing ${part}`);
  const { notice } = await handleStop(root, {});
  for (const part of ["Station one", "first", "Station two", "second"]) assert.ok(notice.includes(part), `missing ${part}`);
});

test("output with no recognisable failure still sends its ending and the log", async () => {
  const { text } = await messageFor({ "out.txt": "line\n".repeat(3000) + "it went wrong here" }, [{ id: "static", checks: [printing("out.txt")] }]);
  assert.match(text, /it went wrong here/);
  assert.match(text, /\.log/);
});

test("a cause at the start of very long output is kept", async () => {
  const root = await project({ stages: [{ id: "static", checks: [{ name: "loud", run: "node loud.mjs" }] }] }, { "loud.mjs": "console.log('not ok 1 - the cause'); for (let i = 0; i < 100000; i++) console.log('ok ' + i + ' - fine'); process.exitCode = 1;" });
  const text = failureSummary(await runPipeline(root, await loadConfig(root)));
  assert.match(text, /not ok 1 - the cause/);
});

test("the message stays inside Claude Code's limit and keeps its instruction however much fails", async () => {
  const checks = Array.from({ length: 30 }, (_, i) => printing("out.txt", `check ${i}`));
  const { text } = await messageFor({ "out.txt": `not ok 1 - ${"x".repeat(5000)}\n`.repeat(20) }, [{ id: "static", checks }]);
  assert.ok(text.length <= MESSAGE_LIMIT, `${text.length} characters`);
  assert.match(text, /Do not weaken, skip or delete the check/);
  for (const { name } of checks) assert.ok(text.includes(`"${name}"`), `missing ${name}`);
});

test("when a check has more failures than fit in detail, all are named or counted", async () => {
  const cases = Array.from({ length: 40 }, (_, i) => `not ok ${i + 1} - case ${i + 1}\n  ---\n${"  detail\n".repeat(10)}`).join("\n");
  const { text } = await messageFor({ "out.txt": cases }, [{ id: "static", checks: [printing("out.txt")] }]);
  for (let i = 1; i <= 40; i++) assert.match(text, new RegExp(`not ok ${i} - case ${i}\\n`));
  const many = await messageFor({ "out.txt": "not ok 1 - the same long failing name\n".repeat(2000) }, [{ id: "static", checks: [printing("out.txt")] }]);
  assert.match(many.text, /and \d+ more/);
});

test("a failing check that deletes the run's folder still blocks", async () => {
  const { text } = await messageFor({}, [{ id: "static", checks: [{ name: "cleaner", run: "rm -rf .factory; echo cleaned too much; exit 1" }] }]);
  assert.match(text, /cleaned too much/);
});

test("warnings that follow a failure aren't shown as its details", () => {
  const output = "b.ts:1:1: error eslint(no-debugger): not allowed\nc.ts:3:1: warning import(x): unrelated";
  assert.deepEqual(failureBlocks(output), ["b.ts:1:1: error eslint(no-debugger): not allowed"]);
});

test("a passing check leaves no log behind", async () => {
  const root = await project({ stages: [{ id: "static", checks: [{ name: "fine", run: "echo fine" }, fail()] }] });
  const run = await runPipeline(root, await loadConfig(root));
  assert.deepEqual(run.stations[0].checks.map((c) => c.evidence.length), [0, 1]);
});

const recognised = [
  ["TypeScript", "ok\nsrc/a.ts(135,14): error TS2322: Type 'string' is not assignable to type 'number'.", /TS2322/],
  ["oxlint", "src/a.ts:1:1: warning import(x): fine\nsrc/b.ts:135:1: error eslint(no-debugger): not allowed", /no-debugger/],
  ["ESLint", "/a.js\n  3:1  warning  Unexpected console  no-console\n  4:1  error  Unexpected var  no-var", /no-var/],
  ["Vitest", " ✓ works 1ms\n   × adds up 12ms\n FAIL  a.test.ts > adds up\nAssertionError: expected 1 to be 2", /expected 1 to be 2/],
  ["architecture rules", "RULE src-never-imports-cli: 1 found, 1 over the baseline of 0.\n  Do this instead: Move it into src/.", /Move it into src/],
  ["Jest", "  ✓ works (1 ms)\n  ✕ adds up (2 ms)\n  ● totals › adds up\n    Expected: 5\n    Received: 4", /Received: 4/],
  ["pytest", "a.py .F\nFAILED a.py::test_sum - assert 4 == 5", /test_sum/],
  ["Go", "ok  \tpkg/a 0.1s\n--- FAIL: TestSum (0.00s)\n    sum_test.go:9: got 4", /got 4/],
  ["a test about warnings", "# Error: connection refused, retrying\nok 1 - retries\nnot ok 2 - shows a warning when negative", /shows a warning/],
  ["a diff containing ok", "not ok 1 - reply\n  {\n    ok: true\n+   total: 4", /total: 4/],
  ["a crash", "starting\nTypeError: x is not a function\n    at a.mjs:3:1", /a\.mjs:3:1/],
];
for (const [tool, output, expected] of recognised) {
  test(`failure lines are found in output from ${tool}`, () => assert.match(failureBlocks(output).join("\n"), expected));
}

test("warnings, passing tests and expected failures aren't reported as causes", () => {
  const output = ["a.ts:1:1: warning import(x): Error: looks scary", "ok 1 - throws Error: when empty", "✔ handles TypeError: gracefully", "not ok 2 - later # TODO not built yet"].join("\n");
  assert.deepEqual(failureBlocks(output), []);
});
