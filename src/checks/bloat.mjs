import { readFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import { changedSinceApproved } from "../approved.mjs";
import { listSourceFiles } from "../config.mjs";
import { git } from "../git.mjs";
import { isTestFile, testsIn } from "../loosened-tests.mjs";
import { withoutComments } from "./read-code.mjs";
import { shapeOf } from "./shape.mjs";

const EXTS = [".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".mts", ".cts"];
const TRIVIAL = /^(?:[\s{}()[\];,.<>/]*|"use \w+";?)$/;
const IMPORTS = /^(?:import\b[^;"'()]*|export\s+(?:type\s+)?(?:\*|\{)[^;"'()]*\bfrom\s*)["'][^"'\n]*["'].*$/gm;
const GENERATED = /(?:^|\/)(?:node_modules|\.next|\.factory|dist|build|coverage)\//;
const IN_SOURCE = /(?:^|\/)(?:src|app|lib|components|pages)\//;
const NAMED_AS_TEST = /\.(?:test|spec)\.\w+$|(?:^|\/)__tests__\//;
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
    const written = withoutComments(text, file).replace(IMPORTS, (statement) => statement.replace(/[^\n]/g, ""));
    const lines = written.split("\n").flatMap((line, i) => (TRIVIAL.test(line.trim()) ? [] : [{ text: line.trim(), line: i + 1 }]));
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
  const { lines, functions, deepest } = shapeOf(text, file);
  return {
    file: lines > limits.file ? [{ file, line: 1, amount: lines - limits.file, detail: `${lines} lines, limit ${limits.file}` }] : [],
    function: functions.filter((f) => f.lines > limits.function).map((f) => ({ file, line: f.line, amount: f.lines - limits.function, detail: `a function of ${f.lines} lines, limit ${limits.function}` })),
    depth: deepest.depth > limits.depth ? [{ file, line: deepest.line, amount: deepest.depth - limits.depth, detail: `nested ${deepest.depth} deep, limit ${limits.depth}` }] : [],
  };
}

const isGenerated = (file) => {
  const at = file.search(GENERATED);
  return at !== -1 && (file.includes("node_modules/") || !IN_SOURCE.test(file.slice(0, at + 1)));
};

function isTest(file, text) {
  if (NAMED_AS_TEST.test(file)) return true;
  if (!isTestFile(file)) return false;
  const folder = file.search(/(?:^|\/)(?:tests?|specs?|e2e)\//);
  const isOutsideTheSource = folder !== -1 && !IN_SOURCE.test(file.slice(0, folder + 1));
  return isOutsideTheSource || testsIn(file, text).length > 0;
}

async function listFiles(root, paths) {
  const listed = await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."]);
  if (listed === null) return listSourceFiles(root, paths, EXTS);
  const folders = paths.map((path) => normalize(path).replace(/\/$/, ""));
  const isWanted = (file) => EXTS.some((ext) => file.endsWith(ext)) && folders.some((folder) => folder === "." || file === folder || file.startsWith(`${folder}/`));
  return listed.split("\0").filter((file) => isWanted(file) && !isGenerated(file));
}

async function readIfThere(root, file) {
  try {
    return { file, text: await readFile(join(root, file), "utf8") };
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "EISDIR") return null;
    throw e;
  }
}

export async function measureBloat(root, { paths, limits }) {
  const names = new Set((await listFiles(root, paths)).map((file) => normalize(file)));
  const read = await Promise.all([...names].sort().map((file) => readIfThere(root, file)));
  const files = read.filter((f) => f && !isTest(f.file, f.text));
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
  const ok = KINDS.every((kind) => measured[kind].total <= bloat.baseline[kind]);
  const changed = ok ? new Set() : await changedSinceApproved(root);
  for (const kind of KINDS) {
    const { total, hits } = measured[kind];
    const allowed = bloat.baseline[kind];
    if (total <= allowed) {
      lines.push(`pass  ${kind}: ${total} ${ABOUT[kind].over} (baseline ${allowed})${total < allowed ? '. Run "factory ratchet" to lock it in.' : ""}`);
      continue;
    }
    lines.push(`BLOAT ${kind}: ${total} ${ABOUT[kind].over}, ${total - allowed} over the baseline of ${allowed}.`, `  Do this instead: ${ABOUT[kind].instead}`);
    const yours = hits.filter((h) => changed.has(h.file));
    const shown = [...yours, ...hits.filter((h) => !changed.has(h.file))].slice(0, MOST_SHOWN);
    for (const h of shown) lines.push(`  ${h.file}:${h.line}  ${h.detail}${changed.has(h.file) ? " (you changed this file)" : ""}`);
    if (hits.length > MOST_SHOWN) lines.push(`  …and ${hits.length - MOST_SHOWN} more, ${Math.max(0, yours.length - MOST_SHOWN)} of them in files you changed.`);
  }
  return { ok, output: lines.join("\n") };
}
