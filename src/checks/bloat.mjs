import { readFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import { listSourceFiles } from "../config.mjs";
import { git } from "../git.mjs";
import { isTestFile } from "../loosened-tests.mjs";
import { shapeOf } from "./shape.mjs";

const EXTS = [".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".mts", ".cts"];
const TRIVIAL = /^(?:[\s{}()[\];,.<>/]*|import\b.*|export .* from .*|\} from .*|"use \w+";?)$/;
const MOST_SHOWN = 10;

const ABOUT = {
  file: { over: "lines over the file limit", instead: "Split the file by responsibility: move one job, with its helpers, into its own file." },
  function: { over: "lines over the function limit", instead: "Pull a step out into its own function, named for what it does." },
  depth: { over: "levels over the nesting limit", instead: "Return early for the special cases, or move the inner block into its own function." },
  duplicate: { over: "duplicated lines", instead: "Write it once and use it in both places. If only values differ, pass them in." },
};
export const KINDS = Object.keys(ABOUT);

function duplicatesIn(files, size) {
  const seen = new Map();
  const found = [];
  for (const { file, text } of files) {
    const lines = text.split("\n").flatMap((line, i) => (TRIVIAL.test(line.trim()) ? [] : [{ text: line.trim(), line: i + 1 }]));
    let copy = null;
    for (let i = 0; i + size <= lines.length; i++) {
      const block = lines.slice(i, i + size).map((l) => l.text).join("\n");
      const first = seen.get(block);
      if (!first) seen.set(block, { file, line: lines[i].line, at: i });
      const isCopy = first && (first.file !== file || i - first.at >= size);
      if (!isCopy) continue;
      if (copy && i <= copy.end) {
        copy.amount += i + size - copy.end;
        copy.end = i + size;
      } else {
        copy = { file, line: lines[i].line, amount: size, end: i + size, detail: `the same as ${first.file}:${first.line}` };
        found.push(copy);
      }
    }
  }
  return found.map(({ file, line, amount, detail }) => ({ file, line, amount, detail: `${amount} lines ${detail}` }));
}

function oversized({ file, text }, limits) {
  const { lines, functions, deepest } = shapeOf(text);
  return {
    file: lines > limits.file ? [{ file, line: 1, amount: lines - limits.file, detail: `${lines} lines, limit ${limits.file}` }] : [],
    function: functions.filter((f) => f.lines > limits.function).map((f) => ({ file, line: f.line, amount: f.lines - limits.function, detail: `a function of ${f.lines} lines, limit ${limits.function}` })),
    depth: deepest.depth > limits.depth ? [{ file, line: deepest.line, amount: deepest.depth - limits.depth, detail: `nested ${deepest.depth} deep, limit ${limits.depth}` }] : [],
  };
}

async function filesToMeasure(root, paths) {
  const [found, listed] = await Promise.all([listSourceFiles(root, paths, EXTS), git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."])]);
  const notIgnored = listed === null ? null : new Set(listed.split("\0"));
  const files = new Set(found.map((file) => normalize(file)));
  return [...files].filter((file) => !isTestFile(file) && (!notIgnored || notIgnored.has(file)));
}

export async function measureBloat(root, { paths, limits }) {
  const names = await filesToMeasure(root, paths);
  const files = await Promise.all(names.map(async (file) => ({ file, text: await readFile(join(root, file), "utf8") })));
  const each = files.map((file) => oversized(file, limits));
  const hits = { file: each.flatMap((x) => x.file), function: each.flatMap((x) => x.function), depth: each.flatMap((x) => x.depth), duplicate: duplicatesIn(files, limits.duplicate) };
  const kinds = Object.fromEntries(KINDS.map((kind) => [kind, { hits: hits[kind].sort((a, b) => b.amount - a.amount), total: hits[kind].reduce((sum, h) => sum + h.amount, 0) }]));
  return { fileCount: files.length, kinds };
}

export async function bloatCheck(root, bloat) {
  if (!bloat) return { ok: false, output: 'This check needs a "bloat" section in factory.config.json. See "Catching bloat" in docs/reference.md.' };
  const { fileCount, kinds: measured } = await measureBloat(root, bloat);
  if (!fileCount) return { ok: false, output: `Nothing was checked: no JavaScript or TypeScript files in ${bloat.paths.join(", ")}. Fix "bloat.paths" in factory.config.json.` };
  const lines = [];
  for (const kind of KINDS) {
    const { total, hits } = measured[kind];
    const allowed = bloat.baseline[kind];
    if (total <= allowed) {
      lines.push(`pass  ${kind}: ${total} ${ABOUT[kind].over} (baseline ${allowed})${total < allowed ? '. Run "factory ratchet" to lock it in.' : ""}`);
      continue;
    }
    lines.push(`BLOAT ${kind}: ${total} ${ABOUT[kind].over}, ${total - allowed} over the baseline of ${allowed}.`, `  Do this instead: ${ABOUT[kind].instead}`);
    for (const h of hits.slice(0, MOST_SHOWN)) lines.push(`  ${h.file}:${h.line}  ${h.detail}`);
    if (hits.length > MOST_SHOWN) lines.push(`  …and ${hits.length - MOST_SHOWN} more. Start with the files you changed.`);
  }
  return { ok: KINDS.every((kind) => measured[kind].total <= bloat.baseline[kind]), output: lines.join("\n") };
}
