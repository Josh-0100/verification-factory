import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { temporaryFolder } from "./helpers.mjs";

const HERE = join(import.meta.dirname, "..");
const SCRIPT = ".claude/skills/verify-factory/scripts/vf.sh";
const NEEDED = ["bin", "src", "ui", "package.json", "factory.config.json", SCRIPT];

const inFolder = (cwd, env = process.env) => (command, ...args) => spawnSync(command, args, { cwd, env, encoding: "utf8" });

async function worktreeOfACopy() {
  const top = join(await temporaryFolder("vf-script-"), "main");
  for (const part of NEEDED) {
    await mkdir(dirname(join(top, part)), { recursive: true });
    await cp(join(HERE, part), join(top, part), { recursive: true });
  }
  await writeFile(join(top, ".claude", "settings.json"), "{}");
  const git = (...args) => assert.equal(inFolder(top)("git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args).status, 0);
  git("init", "-q", "--template=");
  git("add", "-A");
  git("commit", "-qm", "base");
  const worktree = join(top, "..", "worktree");
  git("worktree", "add", "-q", worktree, "-b", "work");
  return { top, worktree };
}

test("a copy launched from a worktree can't touch the real repository, and cleaning up keeps the evidence", { skip: process.platform === "win32" }, async (t) => {
  const { top, worktree } = await worktreeOfACopy();
  const home = join(await temporaryFolder("vf-home-"), "copies");
  const env = { ...process.env, VF_HOME: home, VF_NODE_BIN: dirname(process.execPath) };
  const vf = (...args) => inFolder(worktree, env)("bash", SCRIPT, ...args);
  const history = () => inFolder(top)("git", "log", "--all", "--format=%H %D").stdout;
  t.after(() => vf("cleanup"));

  const launched = vf("launch");
  assert.equal(launched.status, 0, launched.stderr);
  const doctor = vf("doctor");
  assert.equal(doctor.status, 0, doctor.stdout);
  assert.match(doctor.stdout, /ok +the copy has its own git repository/);

  const copy = vf("path").stdout.trim();
  assert.deepEqual(await readdir(join(copy, ".claude")), ["skills"]);
  const before = history();
  assert.equal(inFolder(copy)("git", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "in the copy").status, 0);
  assert.equal(history(), before);

  const evidence = vf("evidence").stdout.trim();
  assert.equal(vf("cleanup").status, 0);
  assert.deepEqual(await readdir(home), []);
  assert.match(await readFile(join(evidence, "instance", "server.log"), "utf8"), /dashboard/);
});
