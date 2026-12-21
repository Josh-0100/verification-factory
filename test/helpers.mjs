import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { cp, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

function goAroundApplesGitLauncher() {
  const outputOf = (command, ...args) => spawnSync(command, args, { encoding: "utf8" }).stdout?.trim();
  if (process.platform !== "darwin" || outputOf("which", "git") !== "/usr/bin/git") return;
  const git = outputOf("xcrun", "-f", "git");
  if (git) process.env.PATH = [dirname(git), process.env.PATH].join(delimiter);
}
goAroundApplesGitLauncher();

const NO_BACKGROUND_TIDYING = { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "maintenance.auto", GIT_CONFIG_VALUE_0: "false", GIT_CONFIG_KEY_1: "gc.auto", GIT_CONFIG_VALUE_1: "0" };
Object.assign(process.env, NO_BACKGROUND_TIDYING);

const temporaryFolders = [];
process.on("exit", () => temporaryFolders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

export async function temporaryFolder(prefix) {
  const folder = await mkdtemp(join(tmpdir(), prefix));
  temporaryFolders.push(folder);
  return folder;
}

const originals = new Map();
export async function copyOf(description, make, to) {
  const key = JSON.stringify(description);
  if (!originals.has(key)) originals.set(key, temporaryFolder("vf-original-").then(async (folder) => (await make(folder), folder)));
  await cp(await originals.get(key), to, { recursive: true });
}

export async function project(config, files = {}) {
  const root = await temporaryFolder("vf-test-");
  await writeFile(join(root, "factory.config.json"), JSON.stringify(config));
  for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
  return root;
}

export const pass = (name = "ok") => ({ name, run: "node -e \"process.exit(0)\"" });
export const fail = (name = "bad") => ({ name, run: "node -e \"console.log('boom'); process.exit(3)\"" });
