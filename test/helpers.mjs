import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

function goAroundApplesGitLauncher() {
  const outputOf = (command, ...args) => spawnSync(command, args, { encoding: "utf8" }).stdout?.trim();
  if (process.platform !== "darwin" || outputOf("which", "git") !== "/usr/bin/git") return;
  const git = outputOf("xcrun", "-f", "git");
  if (git) process.env.PATH = [dirname(git), process.env.PATH].join(delimiter);
}
goAroundApplesGitLauncher();

const temporaryFolders = [];
process.on("exit", () => temporaryFolders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

export async function temporaryFolder(prefix) {
  const folder = await mkdtemp(join(tmpdir(), prefix));
  temporaryFolders.push(folder);
  return folder;
}

export async function project(config, files = {}) {
  const root = await temporaryFolder("vf-test-");
  await writeFile(join(root, "factory.config.json"), JSON.stringify(config));
  for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
  return root;
}

export const pass = (name = "ok") => ({ name, run: "node -e \"process.exit(0)\"" });
export const fail = (name = "bad") => ({ name, run: "node -e \"console.log('boom'); process.exit(3)\"" });
