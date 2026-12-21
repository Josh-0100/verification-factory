import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { checkoutOf } from "../src/git.mjs";
import { temporaryFolder } from "./helpers.mjs";

const execute = promisify(execFile);

test("the current branch and the remote's main branch are found, whichever of them exist", async () => {
  const root = await temporaryFolder("vf-git-");
  const git = async (...args) => (await execute("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root })).stdout.trim();
  const seen = async () => {
    const { head, branch, mainBranch } = await checkoutOf(root);
    return { head, branch, mainBranch };
  };
  assert.equal(await checkoutOf(root), null);
  await git("init", "-q", "-b", "work");
  assert.deepEqual(await seen(), { head: null, branch: null, mainBranch: null });
  await git("commit", "-q", "--allow-empty", "-m", "one");
  const old = await git("rev-parse", "HEAD");
  await git("commit", "-q", "--allow-empty", "-m", "two");
  const head = await git("rev-parse", "HEAD");
  const here = { head, branch: "refs/heads/work" };
  assert.deepEqual(await seen(), { ...here, mainBranch: null });
  await git("update-ref", "refs/remotes/origin/mainly", head);
  assert.deepEqual(await seen(), { ...here, mainBranch: null });
  await git("update-ref", "refs/remotes/origin/master", old);
  assert.deepEqual(await seen(), { ...here, mainBranch: { name: "origin/master", commit: old } });
  await git("update-ref", "refs/remotes/origin/main", head);
  assert.deepEqual(await seen(), { ...here, mainBranch: { name: "origin/main", commit: head } });
  await git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/master");
  assert.deepEqual(await seen(), { ...here, mainBranch: { name: "origin/master", commit: old } });
  await git("update-ref", "refs/remotes/origin/trunk", old);
  await git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  assert.deepEqual(await seen(), { ...here, mainBranch: { name: "origin/trunk", commit: "refs/remotes/origin/trunk" } });
  await git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone");
  await git("checkout", "-q", "--detach");
  assert.deepEqual(await seen(), { head, branch: null, mainBranch: { name: "origin/main", commit: head } });
});
