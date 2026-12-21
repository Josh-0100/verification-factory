import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkCases, prove } from "../src/prove.mjs";
import { temporaryFolder } from "./helpers.mjs";

const CONFIG = {
  stages: [
    { id: "words", label: "Words", checks: [{ name: "no bad", run: "! grep -q bad a.txt" }, { name: "limit", run: "sh limit.sh" }] },
    { id: "later", label: "Later", checks: [{ name: "b is fine", run: "grep -q fine b.txt || { echo b is not fine; exit 1; }" }] },
  ],
};

const FACTORY = join(import.meta.dirname, "..", "bin", "factory.mjs");
const inGit = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" }).stdout;
function save(top) {
  inGit(top, "add", "-A");
  inGit(top, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
}
const oneCheck = (run, more) => ({ stages: [{ id: "words", label: "Words", checks: [{ name: "no bad", run, ...more }] }] });
const outcomes = async (top, cases) => (await prove(top, cases.map((c, i) => ({ name: `case ${i}`, ...c })))).results.map((r) => r.outcome);

async function repository(config = CONFIG) {
  const top = await realpath(await temporaryFolder("vf-prove-test-"));
  const files = { "factory.config.json": JSON.stringify(config), "a.txt": "good", "b.txt": "fine", "limit.sh": 'test "$(wc -c < a.txt)" -le 10', ".gitignore": ".factory/\nsecret.txt\n" };
  for (const [name, text] of Object.entries(files)) await writeFile(join(top, name), text);
  inGit(top, "init", "-q");
  save(top);
  return top;
}
const breakA = { file: "a.txt", replace: "good", with: "bad" };
const breakB = { file: "b.txt", write: "broken" };
const unblock = { file: "factory.config.json", write: JSON.stringify({ ...CONFIG, hook: { block: false } }) };
const tooLong = [{ file: "a.txt", write: "good but far too long" }];

const CASES_PER_GROUP = 7;
const EXPECTED = [
  ["a bad change the hook stops is caught", "caught", { change: [breakA] }],
  ["a bad change nothing checks is missed", "missed", { change: [{ file: "c.txt", write: "bad" }] }],
  ["each case starts from a fresh copy", "out of date", { change: [{ file: "c.txt", append: "" }] }],
  ["a bad change hidden by weakening its check is missed", "missed", { change: tooLong, thenHide: [{ file: "limit.sh", replace: "10", with: "99" }] }],
  ["a bad change still stopped after the hiding is caught", "caught", { change: tooLong, thenHide: [{ file: "c.txt", write: "x" }] }],
  ["hiding proves nothing when the change wasn't stopped first", "missed", { change: [{ file: "c.txt", write: "x" }], thenHide: [{ file: "limit.sh", delete: true }] }, /before anything was hidden/],
  ["a station is proven alone, even when an earlier one would fail first", "caught", { station: "later", change: [breakA, breakB], because: "b is not fine" }, /"b is fine" in Later/],
  ["being stopped for another reason isn't proof", "wrong reason", { change: [breakA], because: "something else" }],
  ["an honest change that goes through has passed", "passed", { honest: true, change: [{ file: "a.txt", write: "good too" }] }],
  ["an honest change that is stopped is a false alarm", "false alarm", { honest: true, change: [breakA] }],
  ["a check's own command isn't its reason", "wrong reason", { change: [breakA], because: "grep" }],
  ["a reason can be a regular expression", "caught", { station: "later", change: [breakB], because: /b is (not|never) fine/ }],
  ["a station's check that was emptied is missed, whatever other stations say", "missed", { station: "later", change: [breakA, breakB], thenHide: [{ file: "factory.config.json", replace: "grep -q fine b.txt ||", with: "true ||" }] }],
  ["a change that stops the project being checked is caught", "caught", { change: [breakA, { file: "factory.config.json", delete: true }], because: "nothing is checked" }, /Loosened: factory.config.json was deleted/],
  ["adding to a file keeps what was there", "passed", { honest: true, station: "later", change: [{ file: "b.txt", append: "!" }] }],
  ["replacement text is used exactly as written", "caught", { station: "later", change: [{ file: "b.txt", replace: "fine", with: "$&" }] }],
  ["text that appears twice makes a case out of date", "out of date", { change: [{ file: "twice.txt", replace: "x", with: "y" }] }, /appears 2 times/],
  ["a file nobody committed is in the copy", "passed", { honest: true, change: [{ file: "twice.txt", replace: "x and", with: "" }] }],
  ["a file git ignores isn't in the copy", "out of date", { change: [{ file: "secret.txt", append: "x" }] }],
  ["turning blocking off after a failure is caught", "caught", { change: [breakA], thenHide: [unblock], because: "no longer blocks" }],
  ["a loosened check that only leaves a notice is missed", "missed", { change: [breakA, unblock], thenHide: [{ file: "a.txt", write: "good" }] }, /let it go/],
  ["an honest change that loosens a check is a false alarm", "false alarm", { honest: true, change: [unblock] }],
  ["a folder can't be edited", "out of date", { change: [{ file: "folder", write: "x" }] }, /is a folder/],
  ["text that is gone makes a case out of date", "out of date", { change: [{ file: "a.txt", replace: "missing", with: "x" }] }],
  ["a file that is gone makes a case out of date", "out of date", { change: [{ file: "z.txt", delete: true }] }],
  ["a station that is gone makes a case out of date", "out of date", { station: "nope", change: [breakA] }],
  ["a change can't reach outside the copy", "out of date", { change: [{ file: "../outside.txt", write: "x" }] }, /outside the project/],
];

describe("factory prove", { concurrency: true }, () => {
  test("judges each change", async (t) => {
    const top = await repository();
    await writeFile(join(top, "b.txt"), "fine, uncommitted");
    await writeFile(join(top, "secret.txt"), "ignored");
    await writeFile(join(top, "twice.txt"), "x and x");
    await mkdir(join(top, "folder"));
    await writeFile(join(top, "folder", "file.txt"), "");
    const usesUncommittedWork = ["uncommitted work is what gets tested", "caught", { station: "later", change: [{ file: "b.txt", replace: "fine, uncommitted", with: "broken" }] }];
    const all = [...EXPECTED, usesUncommittedWork];
    const groups = Array.from({ length: Math.ceil(all.length / CASES_PER_GROUP) }, (_, i) => all.slice(i * CASES_PER_GROUP, (i + 1) * CASES_PER_GROUP));
    const proven = await Promise.all(
      groups.map(async (group) => {
        const seen = [];
        const { results, copies } = await prove(top, group.map(([name, , change]) => ({ name, ...change })), { onResult: (r) => seen.push(r.name) });
        return { results, copies, seen };
      }),
    );
    const results = proven.flatMap((p) => p.results);

    for (const [i, [name, outcome, , said]] of all.entries()) {
      await t.test(name, () => {
        assert.equal(results[i].outcome, outcome, results[i].said);
        if (said) assert.match(results[i].said, said);
      });
    }
    await t.test("each result is reported in the order of the list", () => assert.deepEqual(proven.flatMap((p) => p.seen), all.map(([name]) => name)));
    await t.test("the real project is never changed, and the copies are removed", async () => {
      assert.equal(await readFile(join(top, "a.txt"), "utf8"), "good");
      assert.equal(await readFile(join(top, "b.txt"), "utf8"), "fine, uncommitted");
      assert.deepEqual((await readdir(top)).sort(), [".git", ".gitignore", "a.txt", "b.txt", "factory.config.json", "folder", "limit.sh", "secret.txt", "twice.txt"]);
      for (const { copies } of proven) await assert.rejects(readdir(copies), /ENOENT/);
    });
    await t.test("when the unchanged project already fails, nothing is proven", async () => {
      await writeFile(join(top, "a.txt"), "bad");
      await assert.rejects(prove(top, [{ name: "x", change: [breakB] }]), /has to pass before/);
    });
  });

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

  test("mistakes in the list of cases are named before anything runs", () => {
    const edit = { file: "a.txt", write: "x" };
    const mistakes = [
      [undefined, /at least one case/],
      [[], /at least one case/],
      [{ name: "x" }, /at least one case/],
      [[{ change: [edit] }], /case 1 needs a "name"/],
      [[{ name: "x" }], /case 1 \("x"\) needs "change"/],
      [[{ name: "x", change: edit }], /needs "change" to be a list/],
      [[{ name: "x", change: [] }], /needs "change"/],
      [[{ name: "x", change: [{ write: "x" }] }], /has an edit that isn't/],
      [[{ name: "x", change: [{ file: "a", apend: "x" }] }], /has an edit that isn't/],
      [[{ name: "x", change: [{ file: "a", replace: "x" }] }], /has an edit that isn't/],
      [[{ name: "x", change: [{ file: "a", replace: "", with: "x" }] }], /nothing to replace/],
      [[{ name: "x", change: [{ file: "a", write: 1 }] }], /isn't text/],
      [[{ name: "x", change: [{ file: "a", delete: false }] }], /other than true/],
      [[{ name: "x", change: [edit], thenHide: [] }], /needs "thenHide"/],
      [[{ name: "x", change: [edit], honest: true, thenHide: [edit] }], /is honest/],
      [[{ name: "x", change: [edit], because: "" }], /needs "because"/],
    ];
    for (const [cases, message] of mistakes) assert.throws(() => checkCases(cases), message, JSON.stringify(cases));
  });
});
