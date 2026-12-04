import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, writeFile, chmod, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { project } from "./helpers.mjs";

const HERE = process.cwd();
const NO_FACTORY_AND_NO_NODE = "/usr/bin:/bin";
const posixOnly = { skip: process.platform === "win32" };

const factoryAt = (checkout) => (root, args, path = NO_FACTORY_AND_NO_NODE) =>
  spawnSync(process.execPath, [join(checkout, "bin", "factory.mjs"), ...args, "--root", root], { env: { PATH: path }, encoding: "utf8" });

async function newProject() {
  const root = await mkdtemp(join(tmpdir(), "vf-portable-"));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "demo" }));
  await writeFile(join(root, "src", "a.js"), "export const one = 1;\n");
  return root;
}

async function factoryInstalledSomewhereElse() {
  const checkout = await mkdtemp(join(tmpdir(), "vf-elsewhere-"));
  for (const part of ["bin", "src", "shim", "package.json"]) await cp(join(HERE, part), join(checkout, part), { recursive: true });
  return checkout;
}

test("init and hook install write nothing that names this machine into the files a project shares", posixOnly, async () => {
  const root = await newProject();
  const factory = factoryAt(HERE);
  assert.equal(factory(root, ["init"]).status, 0);
  assert.equal(factory(root, ["hook", "install"]).status, 0);

  const config = await readFile(join(root, "factory.config.json"), "utf8");
  assert.ok(!config.includes(HERE), config);
  assert.doesNotMatch(config, /factory\.mjs/);
  const runs = JSON.parse(config).stages.flatMap((s) => s.checks.map((c) => c.run));
  assert.deepEqual(runs, ["factory check rules", "factory check comments --max 0 src"]);

  await assert.rejects(stat(join(root, ".claude", "settings.json")), { code: "ENOENT" });
  const ignored = (await readFile(join(root, ".gitignore"), "utf8")).split("\n");
  assert.ok(ignored.includes(".claude/settings.local.json"));
  const personal = JSON.parse(await readFile(join(root, ".claude", "settings.local.json"), "utf8"));
  assert.equal(personal.hooks.Stop[0].hooks[0].command, `node "${join(HERE, "bin", "factory.mjs")}" hook`);
});

test("a cloned project runs with a factory that lives somewhere else and isn't on PATH", posixOnly, async () => {
  const original = await newProject();
  assert.equal(factoryAt(HERE)(original, ["init"]).status, 0);

  const clone = await newProject();
  await cp(join(original, "factory.config.json"), join(clone, "factory.config.json"));
  const elsewhere = await factoryInstalledSomewhereElse();
  const run = factoryAt(elsewhere)(clone, ["run"]);
  assert.match(run.stdout, /pass rules/);
  assert.match(run.stdout, /pass comment budget/);
  assert.match(run.stdout, /Landed/);
  assert.equal(run.status, 0);
});

test("inside a run, factory means the factory doing the run, not another one on PATH", posixOnly, async () => {
  const root = await newProject();
  assert.equal(factoryAt(HERE)(root, ["init"]).status, 0);
  const impostors = await mkdtemp(join(tmpdir(), "vf-impostor-"));
  await writeFile(join(impostors, "factory"), "#!/bin/sh\necho wrong factory\nexit 1\n");
  await chmod(join(impostors, "factory"), 0o755);
  const run = factoryAt(HERE)(root, ["run"], `${impostors}:${NO_FACTORY_AND_NO_NODE}`);
  assert.match(run.stdout, /Landed/);
});

test("a config from an older factory, with the factory's full path in it, still runs", posixOnly, async () => {
  const oldForm = `node "${join(HERE, "bin", "factory.mjs")}"`;
  const root = await project({
    stages: [
      { id: "codebase", layer: "codebase", checks: [{ name: "rules", run: `${oldForm} check rules` }] },
      { id: "sweep", layer: "prose", checks: [{ name: "comment budget", run: `${oldForm} check comments --max 0 .` }] },
    ],
  });
  const run = factoryAt(HERE)(root, ["run"], `${join(process.execPath, "..")}:${NO_FACTORY_AND_NO_NODE}`);
  assert.match(run.stdout, /Landed/);
});
