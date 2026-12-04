import { readFile, appendFile } from "node:fs/promises";
import { join } from "node:path";

const withoutSlashes = (line) => line.trim().replace(/^\//, "").replace(/\/$/, "");

export async function keepOutOfGit(root, entry) {
  const file = join(root, ".gitignore");
  const current = await readFile(file, "utf8").catch(() => "");
  if (current.split(/\r?\n/).some((line) => withoutSlashes(line) === withoutSlashes(entry))) return false;
  await appendFile(file, `${current && !current.endsWith("\n") ? "\n" : ""}${entry}\n`);
  return true;
}
