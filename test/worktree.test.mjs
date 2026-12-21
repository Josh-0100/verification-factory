import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FACTORY = join(import.meta.dirname, "..", "bin", "factory.mjs");
const CHECKS_FOR_GOOD = { stages: [{ id: "static", label: "Static orbit", checks: [{ name: "code", run: "grep -q good a.txt" }] }] };

function run(command, args, options = {}, input = "") {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(input);
  });
}

async function git(cwd, ...args) {
  const r = await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd });
  assert.equal(r.status, 0, r.stderr);
}

async function repository(config = CHECKS_FOR_GOOD, subfolder = "") {
  const top = join(await mkdtemp(join(tmpdir(), "vf-worktree-")), "main");
  const project = join(top, subfolder);
  await mkdir(project, { recursive: true });
  await writeFile(join(project, "factory.config.json"), JSON.stringify(config));
  await writeFile(join(project, "a.txt"), "good");
  await writeFile(join(top, ".gitignore"), ".factory/\n");
  await git(top, "init", "-q");
  await git(top, "add", "-A");
  await git(top, "commit", "-qm", "base");
  return { top, project };
}

async function addWorktree(top) {
  const worktree = join(top, "..", "worktree");
  await git(top, "worktree", "add", "-q", worktree, "-b", "work");
  return worktree;
}

async function stop(projectDir, cwd, stop_hook_active = false) {
  const r = await run(process.execPath, [FACTORY, "hook"], { cwd, env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir } }, JSON.stringify({ cwd, session_id: "s", stop_hook_active }));
  return r.stdout ? JSON.parse(r.stdout) : {};
}

describe("worktrees", { concurrency: true }, () => {
  test("bad code in a worktree Claude moved into is blocked", async () => {
    const { top } = await repository();
    const worktree = await addWorktree(top);
    await writeFile(join(worktree, "a.txt"), "bad");
    assert.equal((await stop(top, worktree)).decision, "block");
    await writeFile(join(worktree, "a.txt"), "good again");
    assert.deepEqual(await stop(top, worktree), {});
  });

  test("a worktree without a config is reported as not checked", async () => {
    const { top } = await repository();
    const worktree = await addWorktree(top);
    await git(worktree, "rm", "-q", "factory.config.json");
    assert.match((await stop(top, worktree)).systemMessage, /NOT CHECKED/);
  });

  test("from a subfolder of the project, the project is still what gets checked", async () => {
    const { top } = await repository();
    await mkdir(join(top, "docs"));
    await writeFile(join(top, "a.txt"), "bad");
    assert.equal((await stop(top, join(top, "docs"))).decision, "block");
  });

  test("a project in a subfolder of its repository is found at the same place in a worktree", async () => {
    const { top, project } = await repository(CHECKS_FOR_GOOD, "apps/web");
    const worktree = await addWorktree(top);
    await writeFile(join(worktree, "apps/web/a.txt"), "bad");
    assert.equal((await stop(project, worktree)).decision, "block");
  });

  test("moving to a clean worktree doesn't hide what is broken in the project", async () => {
    const { top } = await repository();
    const worktree = await addWorktree(top);
    await writeFile(join(top, "a.txt"), "bad");
    assert.equal((await stop(top, top)).decision, "block");
    assert.equal((await stop(top, worktree, true)).decision, "block");
  });

  test("leaving a broken worktree doesn't hide it, this turn or the next", async () => {
    const { top } = await repository();
    const worktree = await addWorktree(top);
    await writeFile(join(worktree, "a.txt"), "bad");
    assert.equal((await stop(top, worktree)).decision, "block");
    assert.equal((await stop(top, top, true)).decision, "block");
    assert.match((await stop(top, top)).systemMessage, /NOT LANDED/);
    await git(top, "worktree", "remove", "--force", worktree);
    assert.deepEqual(await stop(top, top), {});
  });

  test("inside a submodule of a worktree, the worktree is still checked", async () => {
    const { top } = await repository();
    const library = await repository();
    await git(top, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library.top, "lib");
    await git(top, "commit", "-qm", "add lib");
    const worktree = await addWorktree(top);
    await git(worktree, "-c", "protocol.file.allow=always", "submodule", "update", "--init", "-q");
    await writeFile(join(worktree, "a.txt"), "bad");
    assert.equal((await stop(top, join(worktree, "lib"))).decision, "block");
  });

  test("messages about a worktree say which folder they mean", async () => {
    const { top } = await repository();
    const worktree = await addWorktree(top);
    await writeFile(join(worktree, "a.txt"), "bad");
    assert.match((await stop(top, worktree)).reason, /\/worktree"/);
    assert.match((await stop(top, worktree)).systemMessage, /factory status --root ".*\/worktree"/);
  });

  test("another repository's config is never run, because it could hold any command", async () => {
    const { top } = await repository();
    const other = await repository({ stages: [{ id: "static", checks: [{ name: "x", run: "touch ran-a-strangers-command" }] }] });
    assert.deepEqual(await stop(top, other.top), {});
    assert.equal(existsSync(join(other.top, "ran-a-strangers-command")), false);
  });
});
