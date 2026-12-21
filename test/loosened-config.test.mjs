import { test } from "node:test";
import assert from "node:assert/strict";
import { loosenedConfig } from "../src/loosened-config.mjs";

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
