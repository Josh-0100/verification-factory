import { readFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { dirname, join, normalize as normPath, relative } from "node:path";
import { listSourceFiles } from "../config.mjs";
import { appendMetric } from "../store.mjs";

const EXTS = [".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".mts", ".cts"];
const BUILTINS = new Set(builtinModules);
const IMPORT_RE = [
  /\bimport\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']/g,
  /\bexport\s+(?:type\s+)?(?:\*|\{[^}]*\})\s*(?:as\s+\w+\s+)?from\s+["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
];

const under = (path, prefix) => {
  const p = prefix.replace(/\/+$/, "");
  return p === "." || path === p || path.startsWith(p + "/");
};

export function findImports(text) {
  const out = [];
  const lines = text.split("\n");
  const offsets = [];
  let pos = 0;
  for (const l of lines) {
    offsets.push(pos);
    pos += l.length + 1;
  }
  const lineAt = (i) => {
    let lo = 0;
    let hi = offsets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (offsets[mid] <= i) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  for (const re of IMPORT_RE) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) out.push({ spec: m[1], line: lineAt(m.index) });
  }
  return out.sort((a, b) => a.line - b.line);
}

export function isPackage(spec) {
  if (spec.startsWith(".") || spec.startsWith("/")) return false;
  if (spec.startsWith("node:") || BUILTINS.has(spec) || BUILTINS.has(spec.split("/")[0])) return false;
  return true;
}

export function resolveSpec(file, spec, aliases = {}) {
  for (const [from, to] of Object.entries(aliases)) {
    if (spec.startsWith(from)) return { path: normPath(to + spec.slice(from.length)).replace(/\\/g, "/") };
  }
  if (spec.startsWith(".")) return { path: normPath(join(dirname(file), spec)).replace(/\\/g, "/") };
  return { package: spec };
}

function targetMatches(target, resolved, spec) {
  if (target === "npm:*") return isPackage(spec) && !resolved.path;
  if (resolved.path) {
    const p = resolved.path.replace(/\.(m|c)?[jt]sx?$/, "");
    const t = target.replace(/\.(m|c)?[jt]sx?$/, "");
    return under(p, t) || under(resolved.path, target);
  }
  return spec === target || spec.startsWith(target + "/");
}

export async function evaluateRules(root, config) {
  const results = [];
  for (const rule of config.rules) {
    const files = await listSourceFiles(root, rule.type === "boundary" ? [rule.from] : rule.paths, EXTS);
    const hits = [];
    for (const f of files) {
      const rel = relative(root, join(root, f)).replace(/\\/g, "/");
      if ((rule.allowIn ?? []).some((a) => under(rel, a))) continue;
      const text = await readFile(join(root, f), "utf8");
      if (rule.type === "boundary") {
        for (const imp of findImports(text)) {
          const resolved = resolveSpec(rel, imp.spec, config.aliases);
          const blocked = rule.cannotImport.find((t) => targetMatches(t, resolved, imp.spec));
          if (blocked) hits.push({ file: rel, line: imp.line, detail: `imports "${imp.spec}"` });
        }
      } else {
        const re = new RegExp(rule.pattern);
        text.split("\n").forEach((line, i) => {
          if (re.test(line)) hits.push({ file: rel, line: i + 1, detail: line.trim().slice(0, 100) });
        });
      }
    }
    results.push({ id: rule.id, type: rule.type, message: rule.message, baseline: rule.baseline, count: hits.length, hits });
  }
  return results;
}

export async function rulesCheck(root, config, runId) {
  const results = await evaluateRules(root, config);
  if (!results.length) {
    return { ok: true, output: "No rules yet. Each time you correct an agent for the same mistake twice, add a rule to factory.config.json with a message that says what to do instead." };
  }
  const lines = [];
  const over = results.filter((r) => r.count > r.baseline);
  for (const r of over) {
    lines.push(`RULE ${r.id}: ${r.count} found, ${r.count - r.baseline} over the baseline of ${r.baseline}.`);
    lines.push(`  Do this instead: ${r.message}`);
    for (const h of r.hits.slice(0, 15)) lines.push(`  ${h.file}:${h.line}  ${h.detail}`);
    if (r.hits.length > 15) lines.push(`  …and ${r.hits.length - 15} more.`);
  }
  if (over.length) lines.push("");
  for (const r of results) {
    if (r.count <= r.baseline) lines.push(`pass  ${r.id}: ${r.count} (baseline ${r.baseline})${r.count < r.baseline ? `. Down ${r.baseline - r.count}: run "factory ratchet" to lock it in.` : ""}`);
  }
  if (runId) for (const r of results) await appendMetric(root, { runId, name: `rule:${r.id}`, value: r.count });
  return { ok: over.length === 0, output: lines.join("\n") };
}
