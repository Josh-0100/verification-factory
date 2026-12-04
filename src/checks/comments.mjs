import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { listSourceFiles } from "../config.mjs";
import { appendMetric } from "../store.mjs";

const EXTS = [".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".mts", ".cts"];

export function countInSource(text) {
  let count = 0;
  let inBlock = false;
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (inBlock) {
      count++;
      if (t.includes("*/")) inBlock = false;
      continue;
    }
    if (t.startsWith("#!")) continue;
    if (t.startsWith("//")) {
      count++;
      continue;
    }
    if (t.startsWith("/*")) {
      count++;
      if (!t.includes("*/")) inBlock = true;
    }
  }
  return count;
}

export async function countComments(root, dirs) {
  const files = await listSourceFiles(root, dirs, EXTS);
  const perFile = [];
  for (const f of files) {
    const n = countInSource(await readFile(join(root, f), "utf8"));
    if (n) perFile.push({ file: f, count: n });
  }
  perFile.sort((a, b) => b.count - a.count);
  return { total: perFile.reduce((s, x) => s + x.count, 0), perFile, files: files.length };
}

export async function commentsCheck(root, dirs, max, runId) {
  const r = await countComments(root, dirs);
  if (runId) await appendMetric(root, { runId, name: "comments", value: r.total });
  const lines = [`${r.total} comment lines in ${r.files} files (budget ${max}).`];
  for (const x of r.perFile.slice(0, 10)) lines.push(`  ${x.count}\t${x.file}`);
  if (r.total > max) lines.push(`Over budget by ${r.total - max}. Run /pstack:no-comments, or make the code say it with names and types.`);
  return { ok: r.total <= max, output: lines.join("\n") };
}
