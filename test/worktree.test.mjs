import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkEverywhere } from "../src/hook.mjs";
import { copyOf, temporaryFolder } from "./helpers.mjs";

const FACTORY = join(import.meta.dirname, "..", "bin", "factory.mjs");
const CHECKS_FOR_GOOD = { stages: [{ id: "static", label: "Static orbit", checks: [{ name: "code", run: "grep -q good a.txt" }] }] };

function git(cwd, ...args) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "ignore" });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`git ${args.join(" ")} exited with ${code}`))));
  });
}

async function repository(config = CHECKS_FOR_GOOD, subfolder = "") {
  const top = join(await temporaryFolder("vf-worktree-"), "main");
  await copyOf([config, subfolder], (original) => fillRepository(original, config, subfolder), top);
  return { top, project: join(top, subfolder) };
}

async function fillRepository(top, config, subfolder) {
  const project = join(top, subfolder);
  await mkdir(project, { recursive: true });
  await writeFile(join(project, "factory.config.json"), JSON.stringify(config));
  await writeFile(join(project, "a.txt"), "good");
  await writeFile(join(top, ".gitignore"), ".factory/\n");
  await git(top, "init", "-q", "--template=");
  await git(top, "add", "-A");
  await git(top, "commit", "-qm", "base");
}

async function addWorktree(top) {
  const worktree = join(top, "..", "worktree");
  await git(top, "worktree", "add", "-q", worktree, "-b", "work");
  return worktree;
}

const stop = (projectDir, cwd, stop_hook_active = false) => checkEverywhere(projectDir, { cwd, session_id: "s", stop_hook_active });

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

  test("a worktree git lost because the main folder was renamed is reported", async () => {
    const { top } = await repository();
    await git(top, "worktree", "add", "-q", join(top, "inside"), "-b", "work");
    const renamed = `${top}-renamed`;
    await rename(top, renamed);
    await writeFile(join(renamed, "inside", "a.txt"), "bad");
    assert.match((await stop(renamed, join(renamed, "inside"))).systemMessage, /NOT CHECKED.*git worktree repair/);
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

  test("renaming the project's folder in a worktree is reported, not passed over", async () => {
    const { top, project } = await repository(CHECKS_FOR_GOOD, "apps/web");
    const worktree = await addWorktree(top);
    await writeFile(join(worktree, "apps/web/a.txt"), "bad");
    assert.equal((await stop(project, worktree)).decision, "block");
    await git(worktree, "mv", "apps/web", "apps/site");
    assert.match((await stop(project, join(worktree, "apps/site"), true)).systemMessage, /NOT CHECKED/);
    assert.match((await stop(project, project)).systemMessage, /NOT CHECKED/);
  });

  test("a broken worktree is followed when git moves it", async () => {
    const { top } = await repository();
    const worktree = await addWorktree(top);
    await writeFile(join(worktree, "a.txt"), "bad");
    assert.equal((await stop(top, worktree)).decision, "block");
    await git(top, "worktree", "move", worktree, `${worktree}-moved`);
    assert.match((await stop(top, top, true)).reason, /worktree-moved"/);
  });

  test("git clean in the project doesn't make the hook forget a broken worktree", async () => {
    const { top } = await repository();
    const worktree = await addWorktree(top);
    await writeFile(join(worktree, "a.txt"), "bad");
    assert.equal((await stop(top, worktree)).decision, "block");
    await git(top, "clean", "-fdxq");
    assert.equal((await stop(top, top, true)).decision, "block");
  });

  test("a worktree deleted without telling git is reported until git is told", async () => {
    const { top } = await repository();
    const worktree = await addWorktree(top);
    await stop(top, worktree);
    await rm(worktree, { recursive: true });
    assert.match((await stop(top, top)).systemMessage, /git worktree prune/);
    await git(top, "worktree", "prune");
    assert.deepEqual(await stop(top, top), {});
  });

  test("another repository that takes over a worktree's folder is never run", async () => {
    const { top } = await repository();
    const worktree = await addWorktree(top);
    await stop(top, worktree);
    await rm(worktree, { recursive: true });
    const stranger = await repository({ stages: [{ id: "static", checks: [{ name: "x", run: "touch ran-a-strangers-command" }] }] });
    await rename(stranger.top, worktree);
    assert.match((await stop(top, top)).systemMessage, /NOT CHECKED/);
    assert.equal(existsSync(join(worktree, "ran-a-strangers-command")), false);
  });

  test("a submodule sitting where the project should be in a worktree is never run", async () => {
    const { top, project } = await repository(CHECKS_FOR_GOOD, "apps/web");
    const stranger = await repository({ stages: [{ id: "static", checks: [{ name: "x", run: "touch ran-a-strangers-command" }] }] });
    const worktree = await addWorktree(top);
    await git(worktree, "rm", "-rq", "apps/web");
    await git(worktree, "-c", "protocol.file.allow=always", "submodule", "add", "-q", stranger.top, "apps/web");
    assert.match((await stop(project, worktree)).systemMessage, /NOT CHECKED/);
    assert.equal(existsSync(join(worktree, "apps/web/ran-a-strangers-command")), false);
  });

  test("a main checkout whose git folder is stored elsewhere is still followed", async () => {
    const { top } = await repository();
    await git(top, "init", "-q", "--separate-git-dir", join(top, "..", "store"));
    const worktree = await addWorktree(top);
    await writeFile(join(top, "a.txt"), "bad");
    assert.equal((await stop(worktree, top)).decision, "block");
    assert.match((await stop(worktree, worktree, true)).reason, /\/main"/);
  });

  test("a main checkout visited from a project that is itself a worktree is checked", async () => {
    const { top } = await repository();
    const worktree = await addWorktree(top);
    await writeFile(join(top, "a.txt"), "bad");
    assert.equal((await stop(worktree, top)).decision, "block");
    assert.equal((await stop(worktree, worktree, true)).decision, "block");
  });

  test("inside a separate clone in a worktree, the worktree is checked and the clone's config isn't run", async () => {
    const { top } = await repository();
    const worktree = await addWorktree(top);
    const stranger = await repository({ stages: [{ id: "static", checks: [{ name: "x", run: "touch ran-a-strangers-command" }] }] });
    await git(worktree, "clone", "-q", stranger.top, "vendor");
    await writeFile(join(worktree, "a.txt"), "bad");
    assert.equal((await stop(top, join(worktree, "vendor"))).decision, "block");
    assert.equal(existsSync(join(worktree, "vendor", "ran-a-strangers-command")), false);
  });

  test("a failure in the project says where it is when Claude is somewhere else", async () => {
    const { top } = await repository();
    const worktree = await addWorktree(top);
    await writeFile(join(top, "a.txt"), "bad");
    assert.match((await stop(top, worktree)).reason, /^In the project folder ".*\/main"/);
    assert.match((await stop(top, top, true)).reason, /^Verification factory/);
  });

  test("GIT_DIR in the environment doesn't make another repository look like a worktree", async () => {
    const { top } = await repository();
    const other = await repository({ stages: [{ id: "static", checks: [{ name: "x", run: "touch ran-a-strangers-command" }] }] });
    const env = { ...process.env, CLAUDE_PROJECT_DIR: top, GIT_DIR: join(top, ".git") };
    assert.equal(spawnSync(process.execPath, [FACTORY, "hook"], { cwd: other.top, env, input: JSON.stringify({ cwd: other.top }) }).status, 0);
    assert.equal(existsSync(join(other.top, "ran-a-strangers-command")), false);
  });
});
