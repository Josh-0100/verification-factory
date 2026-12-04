import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { normalize, loadConfig, ConfigError, listSourceFiles } from "../src/config.mjs";
import { findImports, isPackage, rulesCheck, evaluateRules } from "../src/checks/rules.mjs";
import { ratchet } from "../src/ratchet.mjs";
import { runPipeline } from "../src/runner.mjs";
import { readMetrics } from "../src/store.mjs";
import { project } from "./helpers.mjs";

const stages = [{ id: "codebase", layer: "codebase", checks: [{ run: "true" }] }];
async function repo(rules, files, extra = {}) {
  const root = await project({ stages, rules, ...extra });
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(root, name, ".."), { recursive: true });
    await writeFile(join(root, name), text);
  }
  return root;
}

test("every import form is found, with its line", () => {
  const src = [
    'import a from "./a.js";',
    'import { b,',
    '  c } from "../c.mjs";',
    'import "side-effect";',
    'export * from "./d";',
    'const e = await import("./e.js");',
    'const f = require("f-pkg/sub");',
  ].join("\n");
  assert.deepEqual(
    findImports(src).map((i) => [i.spec, i.line]),
    [["./a.js", 1], ["../c.mjs", 2], ["side-effect", 4], ["./d", 5], ["./e.js", 6], ["f-pkg/sub", 7]],
  );
});

test("packages are told apart from built-ins and local files", () => {
  assert.equal(isPackage("lodash"), true);
  assert.equal(isPackage("@scope/pkg"), true);
  assert.equal(isPackage("node:fs"), false);
  assert.equal(isPackage("fs/promises"), false);
  assert.equal(isPackage("./x"), false);
});

test("a boundary rule catches relative, alias and package imports and names the fix", async () => {
  const root = await repo(
    [
      { id: "ui-not-server", type: "boundary", from: "src/ui", cannotImport: ["src/server", "pg"], message: "Call the API route instead of importing server code." },
    ],
    {
      "src/ui/page.tsx": 'import db from "../server/db";\nimport { x } from "@/server/auth";\nimport pg from "pg";\nimport ok from "../shared/types";\n',
      "src/server/db.ts": "export default 1;\n",
    },
    { aliases: { "@/": "src/" } },
  );
  const r = await rulesCheck(root, await loadConfig(root));
  assert.equal(r.ok, false);
  assert.match(r.output, /RULE ui-not-server: 3 found, 3 over the baseline of 0/);
  assert.match(r.output, /Do this instead: Call the API route/);
  assert.match(r.output, /src\/ui\/page\.tsx:1 {2}imports "\.\.\/server\/db"/);
  assert.match(r.output, /src\/ui\/page\.tsx:2 {2}imports "@\/server\/auth"/);
  assert.doesNotMatch(r.output, /shared\/types/);
});

test("npm:* blocks any package but allows built-ins", async () => {
  const root = await repo([{ id: "no-deps", type: "boundary", from: "src", cannotImport: ["npm:*"], message: "Use a node: built-in instead of a package." }], {
    "src/a.mjs": 'import { readFile } from "node:fs/promises";\nimport path from "path";\nimport chalk from "chalk";\n',
  });
  const [r] = await evaluateRules(root, await loadConfig(root));
  assert.deepEqual(r.hits.map((h) => h.line), [3]);
});

test("a pattern rule respects allowIn and its baseline", async () => {
  const rules = [{ id: "no-timers", type: "pattern", pattern: "setTimeout\\(", paths: ["src"], allowIn: ["src/scheduler.js"], baseline: 1, message: "Wait for the real event instead of a timer." }];
  const root = await repo(rules, { "src/scheduler.js": "setTimeout(run, 5);\n", "src/a.js": "setTimeout(fix, 0);\n" });
  const ok = await rulesCheck(root, await loadConfig(root));
  assert.equal(ok.ok, true, ok.output);
  await writeFile(join(root, "src/b.js"), "setTimeout(fix2, 0);\n");
  const over = await rulesCheck(root, await loadConfig(root));
  assert.equal(over.ok, false);
  assert.match(over.output, /2 found, 1 over the baseline of 1/);
  assert.doesNotMatch(over.output, /scheduler/);
});

test("rules without a do-this-instead message are refused", () => {
  assert.throws(() => normalize({ stages, rules: [{ id: "x", type: "pattern", pattern: "a" }] }), /needs a "message"/);
  assert.throws(() => normalize({ stages, rules: [{ id: "x", type: "pattern", pattern: "(", message: "do something else instead" }] }), ConfigError);
  assert.throws(() => normalize({ stages, rules: [{ id: "x", type: "boundary", from: "src", message: "do something else instead" }] }), /cannotImport/);
});

test("ratchet lowers baselines and comment budgets, and never raises them", async () => {
  const cfg = {
    stages: [{ id: "sweep", layer: "prose", checks: [{ name: "budget", run: "factory check comments --max 5 src" }] }],
    rules: [
      { id: "down", type: "pattern", pattern: "TODO", paths: ["src"], baseline: 4, message: "Finish it now or open an issue." },
      { id: "up", type: "pattern", pattern: "HACK", paths: ["src"], baseline: 0, message: "Fix the cause instead of hacking around it." },
    ],
  };
  const root = await project(cfg);
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/a.js"), "// TODO one\nconst HACK = 1;\n");
  const r = await ratchet(root);
  assert.deepEqual(r.changes, ["rule down: baseline 4 → 1", 'comment budget in "sweep": 5 → 1']);
  assert.equal(r.held.length, 1);
  const saved = JSON.parse(await readFile(join(root, "factory.config.json"), "utf8"));
  assert.equal(saved.rules.find((x) => x.id === "down").baseline, 1);
  assert.equal(saved.rules.find((x) => x.id === "up").baseline, 0);
  assert.equal(saved.stages[0].checks[0].run, "factory check comments --max 1 src");
});

test("each run records rule counts so the dashboard can show trends", async () => {
  const bin = join(process.cwd(), "bin", "factory.mjs");
  const root = await repo(
    [{ id: "no-todo", type: "pattern", pattern: "TODO", paths: ["src"], baseline: 5, message: "Finish it now or open an issue." }],
    { "src/a.js": "// TODO\n" },
  );
  const cfg = JSON.parse(await readFile(join(root, "factory.config.json"), "utf8"));
  cfg.stages = [{ id: "codebase", layer: "codebase", checks: [{ name: "rules", run: `node "${bin}" check rules` }] }];
  await writeFile(join(root, "factory.config.json"), JSON.stringify(cfg));
  await runPipeline(root, await loadConfig(root));
  await writeFile(join(root, "src/a.js"), "const done = 1;\n");
  await runPipeline(root, await loadConfig(root));
  const m = await readMetrics(root);
  assert.deepEqual(m["rule:no-todo"].map((p) => p.value), [1, 0]);
});

test("a nested checkout, such as a git worktree, is not scanned as this project's code", async () => {
  const root = await repo([], {
    "src/a.mjs": 'import "node:fs";',
    ".claude/worktrees/agent-1/.git": "gitdir: /elsewhere",
    ".claude/worktrees/agent-1/src/b.mjs": 'import "lodash";',
    "vendor/lib/.git/HEAD": "ref: refs/heads/main",
    "vendor/lib/c.mjs": 'import "left-pad";',
  });
  assert.deepEqual(await listSourceFiles(root, ["."], [".mjs"]), ["src/a.mjs"]);
});
