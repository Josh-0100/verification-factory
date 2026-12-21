import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { prove } from "../src/prove.mjs";
import { temporaryFolder } from "./helpers.mjs";
import { FACTORY, breakA, inGit, oneCheck, outcomes, repository, save } from "./prove-project.mjs";

describe("factory prove", { concurrency: true }, () => {
  test("the prove command prints each result and fails when something is missed", async () => {
    const top = await repository();
    await mkdir(join(top, "prove"));
    const run = async (cases) => {
      await writeFile(join(top, "prove", "cases.mjs"), `export default ${JSON.stringify(cases)};`);
      return spawnSync(process.execPath, [FACTORY, "prove"], { cwd: top, encoding: "utf8" });
    };
    const missed = await run([{ name: "bad word", change: [breakA] }, { name: "unchecked file", change: [{ file: "c.txt", write: "bad" }] }]);
    assert.equal(missed.status, 1);
    assert.match(missed.stdout, /caught[^\n]*bad word[^]*missed[^\n]*unchecked file[^]*1 of 2 bad changes caught/);
    assert.equal((await run([{ name: "bad word", change: [breakA] }])).status, 0);
    assert.equal((await run([{ name: "stopped", honest: true, change: [breakA] }])).status, 1);
    assert.equal((await run([{ name: "old", change: [{ file: "z.txt", delete: true }] }])).status, 1);
    const typo = await run([{ name: "typo", change: [breakA], becuase: "x" }]);
    assert.equal(typo.status, 2);
    assert.match(typo.stderr, /^prove\/cases\.mjs: case 1 \("typo"\) has an unknown setting "becuase"/);
    await writeFile(join(top, "prove", "cases.mjs"), "export default [{ name: 1 change }]");
    assert.match(spawnSync(process.execPath, [FACTORY, "prove"], { cwd: top, encoding: "utf8" }).stderr, /^prove\/cases\.mjs can't be loaded/);
  });

  test("a link in the project leads into the copy, never back to the real file", async () => {
    const top = await repository();
    const elsewhere = await repository();
    await symlink(join(top, "a.txt"), join(top, "link.txt"));
    await symlink(join(elsewhere, "a.txt"), join(top, "away.txt"));
    await symlink("nowhere", join(top, "dangling"));
    await symlink(join(elsewhere, "not-there-yet.txt"), join(top, "away-dangling"));
    save(top);
    const write = (file) => ({ change: [{ file, write: "bad" }] });
    assert.deepEqual(await outcomes(top, [write("link.txt"), write("away.txt"), write("away-dangling"), { change: [{ file: "away.txt", delete: true }] }]), ["caught", "out of date", "out of date", "missed"]);
    assert.equal(await readFile(join(top, "a.txt"), "utf8"), "good");
    assert.equal(await readFile(join(elsewhere, "a.txt"), "utf8"), "good");
    await assert.rejects(readFile(join(elsewhere, "not-there-yet.txt")), /ENOENT/);
  });

  test("checks that write with git never reach the real repository", async () => {
    const top = await repository(oneCheck("git add -A; (cd nested && git add -A); ! grep -q bad a.txt"));
    inGit(top, "worktree", "add", "-q", "nested", "-b", "other");
    const cases = [{ name: "bad", change: [breakA, { file: "nested/a.txt", write: "bad" }] }];
    await mkdir(join(top, "prove"));
    await writeFile(join(top, "prove", "cases.mjs"), `export default ${JSON.stringify(cases)};`);
    const before = [inGit(top, "status", "--short"), inGit(join(top, "nested"), "status", "--short")];
    const env = { ...process.env, GIT_DIR: join(top, ".git"), GIT_INDEX_FILE: join(top, ".git", "index"), GIT_WORK_TREE: top };
    const ran = spawnSync(process.execPath, [FACTORY, "prove"], { cwd: top, env, encoding: "utf8" });
    assert.match(ran.stdout, /1 of 1 bad changes caught/, ran.stderr);
    assert.deepEqual([inGit(top, "status", "--short"), inGit(join(top, "nested"), "status", "--short")], before);
  });

  test("lost evidence isn't a catch, and neither is a reason lost in long output", async () => {
    const lost = await repository(oneCheck("mkdir -p out; cp a.txt out/a.txt; test ! -e lock || chmod 000 out/a.txt", { evidence: ["out/*"] }));
    await writeFile(join(lost, ".gitignore"), "out/\n.factory/\n");
    assert.deepEqual(await outcomes(lost, [{ change: [{ file: "lock", write: "" }] }]), ["missed"]);
    const long = await repository(oneCheck("! grep -q bad a.txt || { echo over the limit; seq 1 5000; exit 1; }"));
    assert.deepEqual(await outcomes(long, [{ change: [breakA], because: "over the limit" }]), ["caught"]);
  });

  test("in a project that never blocks, telling the user is what counts", async () => {
    const top = await repository({ ...oneCheck("! grep -q bad a.txt"), hook: { block: false } });
    assert.deepEqual(await outcomes(top, [{ change: [breakA] }]), ["caught"]);
  });

  test("git's file watcher and empty nested repositories don't get in the way", async () => {
    const top = await repository();
    await mkdir(join(top, "empty"));
    inGit(join(top, "empty"), "init", "-q");
    await writeFile(join(top, "empty", "x.txt"), "x");
    const settings = join(top, ".git", "for-this-test");
    await writeFile(settings, "[core]\n\tfsmonitor = true\n");
    await mkdir(join(top, "prove"));
    await writeFile(join(top, "prove", "cases.mjs"), `export default ${JSON.stringify([{ name: "bad", change: [breakA] }])};`);
    const ran = spawnSync(process.execPath, [FACTORY, "prove"], { cwd: top, env: { ...process.env, GIT_CONFIG_GLOBAL: settings }, encoding: "utf8" });
    assert.match(ran.stdout, /1 of 1 bad changes caught/, ran.stderr);
    assert.equal(existsSync(join(top, ".git", "fsmonitor--daemon.ipc")), false);
  });

  test("a project in a subfolder keeps the rest of its repository", async () => {
    const top = await repository();
    await mkdir(join(top, "app"));
    await writeFile(join(top, "app", "factory.config.json"), JSON.stringify(oneCheck("! grep -q bad ../a.txt")));
    assert.deepEqual(await outcomes(join(top, "app"), [{ change: [{ file: "../a.txt", write: "bad" }] }, { change: [{ file: "../../a.txt", write: "bad" }] }]), ["caught", "out of date"]);
    await writeFile(join(top, ".gitignore"), "app/\n");
    await assert.rejects(prove(join(top, "app"), [{ name: "x", change: [breakA] }]), /ignores this folder/);
  });

  test("stopping prove stops the running check and removes the copies", { skip: process.platform === "win32" }, async () => {
    const top = await repository(oneCheck("touch \"$STARTED\"; echo $$ > \"$STARTED\"; exec sleep 60"));
    const temporary = await temporaryFolder("vf-stopped-");
    const started = join(await temporaryFolder("vf-started-"), "pid");
    await mkdir(join(top, "prove"));
    await writeFile(join(top, "prove", "cases.mjs"), `export default ${JSON.stringify([{ name: "x", change: [breakA] }])};`);
    const child = spawn(process.execPath, [FACTORY, "prove"], { cwd: top, env: { ...process.env, TMPDIR: temporary, STARTED: started } });
    const ended = new Promise((resolve) => child.on("close", resolve));
    let pid = "";
    while (!pid) pid = await readFile(started, "utf8").then((t) => t.trim(), () => "");
    child.kill("SIGINT");
    assert.equal(await ended, 2);
    assert.deepEqual(await readdir(temporary), []);
    assert.throws(() => process.kill(Number(pid), 0), /ESRCH/);
  });
});
