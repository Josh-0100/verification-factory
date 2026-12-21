import { execFile } from "node:child_process";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { listSourceFiles } from "../config.mjs";

function problemIn(file) {
  return new Promise((resolve) => execFile(process.execPath, ["--check", file], (failed, _, said) => resolve(failed ? said.trim() || failed.message : null)));
}

export async function syntaxCheck(root, paths) {
  const files = await listSourceFiles(root, paths, [".js", ".mjs", ".cjs"]);
  const problems = new Map();
  const waiting = files.values();
  const checkTheRest = async () => {
    for (const file of waiting) problems.set(file, await problemIn(join(root, file)));
  };
  await Promise.all(Array.from({ length: availableParallelism() }, checkTheRest));
  const bad = files.filter((file) => problems.get(file));
  const output = [...bad.map((file) => `FAIL ${file}\n${problems.get(file)}`), `${files.length - bad.length} of ${files.length} files parse.`].join("\n");
  return { ok: bad.length === 0, output };
}
