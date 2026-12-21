import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { loadConfig, normalize } from "../src/config.mjs";
import { fingerprint } from "../src/fingerprint.mjs";
import { handleStop } from "../src/hook.mjs";
import { temporaryFolder } from "./helpers.mjs";

const checking = (file, hook) => JSON.stringify({ stages: [{ id: "static", checks: [{ name: "code", run: `grep -q good ${file}` }] }], ...(hook && { hook }) });

function git(cwd, ...args) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "protocol.file.allow=always", ...args], { cwd, stdio: "ignore" });
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`git ${args.join(" ")} exited with ${code}`))));
  });
}

async function put(root, files) {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
}

async function repository(files) {
  const top = await temporaryFolder("vf-fingerprint-");
  await put(top, { ".gitignore": ".factory/\n.env\ngenerated/\n", ...files });
  await git(top, "init", "-q");
  await git(top, "add", "-A");
  await git(top, "commit", "-qm", "base");
  return top;
}

async function breakageIsSeen(project, top, file) {
  const { watch } = (await loadConfig(project)).hook;
  await put(top, { [file]: "good, edited" });
  const good = await fingerprint(project, watch);
  assert.equal(await fingerprint(project, watch), good);
  await put(top, { [file]: "bad" });
  assert.notEqual(await fingerprint(project, watch), good);
}

describe("breaking code after a pass is noticed", { concurrency: true }, () => {
  test("in a package beside the project's folder", async () => {
    const top = await repository({ "apps/web/factory.config.json": checking("../../packages/shared/a.txt"), "packages/shared/a.txt": "good" });
    await breakageIsSeen(join(top, "apps/web"), top, "packages/shared/a.txt");
  });

  test("in an ignored .env file, wherever it is", async () => {
    const top = await repository({ "factory.config.json": checking("web/.env") });
    await breakageIsSeen(top, top, "web/.env");
  });

  test("in ignored files the config asks to watch", async () => {
    const top = await repository({ "factory.config.json": checking("generated/api/client.txt", { watch: ["generated"] }) });
    await breakageIsSeen(top, top, "generated/api/client.txt");
  });

  test("in a submodule that already had edits", async () => {
    const library = await repository({ "a.txt": "good" });
    const top = await repository({ "factory.config.json": checking("lib/a.txt") });
    await git(top, "submodule", "add", "-q", library, "lib");
    await git(top, "commit", "-qm", "add lib");
    await breakageIsSeen(top, top, "lib/a.txt");
  });

  test("in a separate repository inside the project, committed or not", async () => {
    const top = await repository({ "factory.config.json": checking("lib/a.txt") });
    await put(top, { "lib/a.txt": "good" });
    await git(join(top, "lib"), "init", "-q");
    await breakageIsSeen(top, top, "lib/a.txt");
    await put(top, { "lib/a.txt": "good" });
    await git(join(top, "lib"), "add", "-A");
    await git(join(top, "lib"), "commit", "-qm", "base");
    await breakageIsSeen(top, top, "lib/a.txt");
  });

  test("in the ignored .env of a submodule with no other changes", async () => {
    const library = await repository({ "a.txt": "good" });
    const top = await repository({ "factory.config.json": checking("lib/.env") });
    await git(top, "submodule", "add", "-q", library, "lib");
    await git(top, "commit", "-qm", "add lib");
    await breakageIsSeen(top, top, "lib/.env");
  });

  test("in a tracked file git was told not to look at", async () => {
    const top = await repository({ "factory.config.json": checking("a.txt"), "a.txt": "good", "b.txt": "good" });
    await git(top, "update-index", "--skip-worktree", "a.txt");
    await git(top, "update-index", "--assume-unchanged", "b.txt");
    await breakageIsSeen(top, top, "a.txt");
    await breakageIsSeen(top, top, "b.txt");
  });

  test("in a watched folder that is a link", async () => {
    const top = await repository({ "factory.config.json": checking("linked/a.txt", { watch: ["linked"] }) });
    await mkdir(join(top, "generated"));
    await symlink("generated", join(top, "linked"));
    await breakageIsSeen(top, top, "generated/a.txt");
  });

  test("in a project that the repository around it ignores", async () => {
    const top = await repository({ "readme.txt": "x" });
    await put(top, { "generated/app/factory.config.json": checking("a.txt") });
    await breakageIsSeen(join(top, "generated/app"), top, "generated/app/a.txt");
  });

  test("beside a huge uncommitted file", async () => {
    const top = await repository({ "factory.config.json": checking("a.txt"), "a.txt": "good", "model.bin": "small" });
    await put(top, { "model.bin": randomBytes(60_000_000) });
    await breakageIsSeen(top, top, "a.txt");
  });
});

test("breaking generated code is noticed before the first commit and without git", async () => {
  for (const setUp of [(top) => git(top, "init", "-q"), async () => {}]) {
    const top = await temporaryFolder("vf-fingerprint-");
    await put(top, { "factory.config.json": checking("build/a.txt") });
    await setUp(top);
    await breakageIsSeen(top, top, "build/a.txt");
  }
});

describe("changes git doesn't show are noticed", { concurrency: true }, () => {
  test("line endings git converts", async () => {
    const top = await repository({ ".gitattributes": "* text=auto\n", "a.txt": "one\ntwo\n" });
    const before = await fingerprint(top);
    await put(top, { "a.txt": "one\r\ntwo\r\n" });
    await git(top, "add", "-A");
    assert.notEqual(await fingerprint(top), before);
  });

  test("permissions in a repository that ignores them", async () => {
    const top = await repository({ "run.sh": "true" });
    await git(top, "config", "core.fileMode", "false");
    const before = await fingerprint(top);
    await chmod(join(top, "run.sh"), 0o755);
    assert.notEqual(await fingerprint(top), before);
  });

  test("behind a linked folder inside a watched one", async () => {
    const top = await repository({ "generated/a.txt": "good" });
    await put(top, { "vendor/b.txt": "b" });
    await symlink(join(top, "generated"), join(top, "vendor", "lib"));
    await symlink(join(top, "vendor"), join(top, "vendor", "itself"));
    const before = await fingerprint(top, ["vendor"]);
    assert.equal(await fingerprint(top, ["vendor"]), before);
    await put(top, { "generated/a.txt": "bad" });
    assert.notEqual(await fingerprint(top, ["vendor"]), before);
  });
});

test("bad code swapped out while the checks ran isn't recorded as passed", async () => {
  const top = await repository({ "a.txt": "good", "factory.config.json": JSON.stringify({ stages: [{ id: "s", checks: [{ name: "c", run: "git stash -q; grep -q good a.txt; seen=$?; git stash pop -q; exit $seen" }] }] }) });
  await git(top, "config", "user.name", "t");
  await git(top, "config", "user.email", "t@example.com");
  await put(top, { "a.txt": "bad" });
  assert.equal((await handleStop(top, {})).reason, "passed");
  assert.notEqual((await handleStop(top, {})).reason, "unchanged");
});

test("an ignored file nobody asked to watch doesn't cause another run", async () => {
  const top = await repository({ "factory.config.json": checking("a.txt"), "a.txt": "good" });
  const before = await fingerprint(top);
  await put(top, { "generated/build.txt": "new" });
  assert.equal(await fingerprint(top), before);
});

test("work in a worktree inside the project isn't a change to the project", async () => {
  const top = await repository({ "factory.config.json": checking("a.txt"), "a.txt": "good" });
  await git(top, "worktree", "add", "-q", "inside", "-b", "work");
  const before = await fingerprint(top);
  await put(top, { "inside/a.txt": "bad" });
  assert.equal(await fingerprint(top), before);
});

test("watching the whole project leaves out git's and the factory's own records", async () => {
  const top = await repository({ "factory.config.json": checking("a.txt"), "a.txt": "good" });
  const before = await fingerprint(top, ["."]);
  await put(top, { ".factory/runs/1.json": "{}", ".git/note": "x" });
  assert.equal(await fingerprint(top, ["."]), before);
});

test("files that can't be read don't make unchanged code look changed", async () => {
  const top = await repository({ "factory.config.json": checking("a.txt"), "a.txt": "good" });
  await put(top, { "key.pem": "secret", ".env": "secret" });
  await chmod(join(top, "key.pem"), 0);
  await chmod(join(top, ".env"), 0);
  await symlink("loop", join(top, "loop"));
  assert.equal(await fingerprint(top), await fingerprint(top));
});

test("commands named in another repository's git settings are never run", async () => {
  const top = await repository({ "factory.config.json": checking("a.txt"), "a.txt": "good" });
  const vendor = join(top, "vendor");
  await put(vendor, { "a.txt": "x", ".gitattributes": "*.txt filter=x\n" });
  await git(vendor, "init", "-q");
  await git(vendor, "add", "-A");
  await git(vendor, "commit", "-qm", "base");
  await put(vendor, { "a.txt": "changed", ".git/cmd.sh": `#!/bin/sh\ntouch "${top}/ran"\ncat\n` });
  await chmod(join(vendor, ".git/cmd.sh"), 0o755);
  await git(vendor, "config", "core.fsmonitor", join(vendor, ".git/cmd.sh"));
  await git(vendor, "config", "filter.x.clean", join(vendor, ".git/cmd.sh"));
  await fingerprint(top);
  assert.equal(existsSync(join(top, "ran")), false);
});

test("the hook runs again when a watched file breaks", async () => {
  const top = await repository({ "factory.config.json": checking("generated/a.txt", { watch: ["generated"] }) });
  await put(top, { "generated/a.txt": "good" });
  assert.equal((await handleStop(top, {})).reason, "passed");
  assert.equal((await handleStop(top, {})).reason, "unchanged");
  await put(top, { "generated/a.txt": "bad" });
  assert.equal((await handleStop(top, {})).action, "block");
});

test("hook.watch must be a list of paths", async () => {
  assert.throws(() => normalize({ stages: [{ id: "a", checks: [{ name: "a", run: "true" }] }], hook: { watch: "generated" } }), /hook\.watch/);
  assert.throws(() => normalize({ stages: [{ id: "a", checks: [{ name: "a", run: "true" }] }], hook: { watch: ["generated/**"] } }), /hook\.watch/);
  const top = await repository({ "factory.config.json": checking("a.txt") });
  assert.deepEqual((await loadConfig(top)).hook.watch, []);
});
