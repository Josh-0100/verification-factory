import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FACTORY = join(import.meta.dirname, "..", "bin", "factory.mjs");
const CHECKS_FOR_GOOD = { stages: [{ id: "static", label: "Static orbit", checks: [{ name: "code", run: "grep -q good a.txt" }] }] };

const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
};

async function repository(config = CHECKS_FOR_GOOD, subfolder = "") {
  const top = join(await mkdtemp(join(tmpdir(), "vf-worktree-")), "main");
  const project = join(top, subfolder);
  await mkdir(project, { recursive: true });
  await writeFile(join(project, "factory.config.json"), JSON.stringify(config));
  await writeFile(join(project, "a.txt"), "good");
  await writeFile(join(top, ".gitignore"), ".factory/\n");
  git(top, "init", "-q");
  git(top, "add", "-A");
  git(top, "commit", "-qm", "base");
  return { top, project };
}

function addWorktree(top) {
  const worktree = join(top, "..", "worktree");
  git(top, "worktree", "add", "-q", worktree, "-b", "work");
  return worktree;
}

function stop(projectDir, cwd) {
  const r = spawnSync(process.execPath, [FACTORY, "hook"], { cwd, env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir }, input: JSON.stringify({ cwd }), encoding: "utf8" });
  return r.stdout ? JSON.parse(r.stdout) : {};
}

test("bad code in a worktree Claude moved into is blocked", async () => {
  const { top } = await repository();
  const worktree = addWorktree(top);
  await writeFile(join(worktree, "a.txt"), "bad");
  assert.equal(stop(top, worktree).decision, "block");
  await writeFile(join(worktree, "a.txt"), "good again");
  assert.deepEqual(stop(top, worktree), {});
});

test("a worktree without a config is reported as not checked", async () => {
  const { top } = await repository();
  const worktree = addWorktree(top);
  git(worktree, "rm", "-q", "factory.config.json");
  assert.match(stop(top, worktree).systemMessage, /NOT CHECKED/);
});

test("from a subfolder of the project, the project is still what gets checked", async () => {
  const { top } = await repository();
  await mkdir(join(top, "docs"));
  await writeFile(join(top, "a.txt"), "bad");
  assert.equal(stop(top, join(top, "docs")).decision, "block");
});

test("a project in a subfolder of its repository is found at the same place in a worktree", async () => {
  const { top, project } = await repository(CHECKS_FOR_GOOD, "apps/web");
  const worktree = addWorktree(top);
  await writeFile(join(worktree, "apps/web/a.txt"), "bad");
  assert.equal(stop(project, worktree).decision, "block");
});

test("another repository's config is never run, because it could hold any command", async () => {
  const { top } = await repository();
  const other = await repository({ stages: [{ id: "static", checks: [{ name: "x", run: "touch ran-a-strangers-command" }] }] });
  assert.deepEqual(stop(top, other.top), {});
  assert.equal(existsSync(join(other.top, "ran-a-strangers-command")), false);
});
