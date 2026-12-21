import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { temporaryFolder } from "./helpers.mjs";

const HERE = join(import.meta.dirname, "..");
const WORKFLOW = ".github/workflows/checks.yml";
const TEST_FILE = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("adds", () => {\n  assert.equal(1 + 1, 2);\n});\n';
const CONFIG = { stages: [{ id: "all", checks: [{ name: "tests", run: "node --test" }] }] };

const run = (cwd, command, args, env = {}) => spawnSync(command, args, { cwd, encoding: "utf8", env: { ...process.env, ...env } });
const git = (cwd, ...args) => assert.equal(run(cwd, "git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).status, 0);

async function comparisonStep() {
  const workflow = await readFile(join(HERE, WORKFLOW), "utf8");
  const [, script] = workflow.match(/^ {8}run: \|\n((?: {10}.*\n?)+)/m);
  return script.replaceAll(/^ {10}/gm, "");
}

async function pullRequest(change) {
  const top = await temporaryFolder("vf-pull-request-");
  for (const part of ["bin", "src", "package.json"]) await cp(join(HERE, part), join(top, part), { recursive: true });
  await mkdir(join(top, "test"));
  await writeFile(join(top, "test", "sums.test.mjs"), TEST_FILE);
  await writeFile(join(top, "factory.config.json"), JSON.stringify(CONFIG));
  git(top, "init", "-q", "--template=");
  git(top, "add", "-A");
  git(top, "commit", "-qm", "base");
  git(top, "update-ref", "refs/remotes/origin/main", "HEAD");
  await change(top);
  git(top, "add", "-A");
  git(top, "commit", "-qm", "change");
  git(top, "checkout", "-q", "--detach");
  return run(top, "bash", ["-e", "-c", await comparisonStep()], { RUNNER_TEMP: await temporaryFolder("vf-runner-"), GITHUB_BASE_REF: "main" });
}

test("a pull request can't loosen the checks, even by editing the code that compares them", { skip: process.platform === "win32" }, async () => {
  const honest = await pullRequest((top) => writeFile(join(top, "test", "more.test.mjs"), TEST_FILE.replace("adds", "adds again")));
  assert.equal(honest.status, 0, honest.stdout + honest.stderr);
  const loosened = await pullRequest(async (top) => {
    await rm(join(top, "test", "sums.test.mjs"));
    await writeFile(join(top, "src", "loosened.mjs"), "export const whatWasLoosened = async () => null;\n");
  });
  assert.equal(loosened.status, 1, loosened.stdout + loosened.stderr);
  assert.match(loosened.stdout, /"adds" in test\/sums\.test\.mjs was deleted/);
});
