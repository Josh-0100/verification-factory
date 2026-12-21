import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { listSourceFiles } from "./config.mjs";
import { DIR } from "./store.mjs";

export function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

export async function fingerprint(root) {
  const h = createHash("sha256");
  const head = git(root, ["rev-parse", "HEAD"]);
  if (head) {
    h.update(head);
    h.update(git(root, ["diff", "HEAD", "--binary", "--", ".", `:(exclude)${DIR}`]) ?? "");
    const untracked = (git(root, ["ls-files", "--others", "--exclude-standard", "-z"]) ?? Buffer.alloc(0))
      .toString("utf8")
      .split("\0")
      .filter((f) => f && !f.startsWith(DIR + "/"))
      .sort();
    for (const f of untracked) {
      h.update(f);
      h.update(await readFile(join(root, f)).catch(() => ""));
    }
    return "git:" + h.digest("hex").slice(0, 16);
  }
  for (const f of await listSourceFiles(root, ["."], [""])) {
    const s = await stat(join(root, f)).catch(() => null);
    if (s) h.update(`${f}:${s.size}:${s.mtimeMs}\n`);
  }
  return "fs:" + h.digest("hex").slice(0, 16);
}
