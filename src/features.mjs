import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { listRuns, readRun } from "./store.mjs";

async function findFeatureDir(root, configured) {
  if (configured) return configured;
  const skills = join(root, ".claude", "skills");
  try {
    for (const d of (await readdir(skills)).sort()) {
      if (!d.startsWith("verify-")) continue;
      const rel = join(".claude", "skills", d, "features");
      const ok = await readdir(join(root, rel)).then(() => true, () => false);
      if (ok) return rel;
    }
  } catch {}
  return null;
}

export function parseFeature(id, text) {
  const lines = text.split("\n");
  const title = (lines.find((l) => /^#\s/.test(l)) ?? `# ${id}`).replace(/^#\s+/, "").trim();
  const sections = {};
  let current = "_intro";
  for (const l of lines) {
    if (/^#\s/.test(l)) continue;
    const h = l.match(/^##\s+(.*)/);
    if (h) {
      current = h[1].trim();
      continue;
    }
    (sections[current] ??= []).push(l);
  }
  const text_ = (k) => (sections[k] ?? []).join("\n").trim();
  const find = (re) => text_(Object.keys(sections).find((k) => re.test(k)) ?? "");
  return {
    id,
    title,
    summary: text_("_intro").split(/\n\s*\n/)[0]?.trim() ?? "",
    reach: find(/^how to get to it/i),
    drive: find(/^driving it/i),
    gotchas: find(/^gotchas/i),
  };
}

export async function loadFeatures(root, config) {
  const dir = await findFeatureDir(root, config?.features);
  if (!dir) return { dir: null, features: [] };
  let names = [];
  try {
    names = (await readdir(join(root, dir))).filter((n) => n.endsWith(".md") && n.toLowerCase() !== "readme.md").sort();
  } catch {
    return { dir, features: [], error: `Feature folder "${dir}" not found.` };
  }
  const features = [];
  for (const n of names) features.push(parseFeature(n.slice(0, -3), await readFile(join(root, dir, n), "utf8")));
  return { dir, features };
}

export async function featureCoverage(root, config, limit = 60) {
  const { dir, features, error } = await loadFeatures(root, config);
  const known = new Set(features.map((f) => f.id));
  const latest = {};
  const unknown = new Set();
  for (const r of await listRuns(root, limit)) {
    const run = await readRun(root, r.id);
    for (const st of run?.stations ?? []) {
      for (const c of st.checks ?? []) {
        for (const f of c.features ?? []) {
          if (!known.has(f)) unknown.add(f);
          if (latest[f]) continue;
          latest[f] = { ok: c.ok, runId: run.id, at: run.startedAt, station: st.label, check: c.name, evidence: c.evidence ?? [] };
        }
      }
    }
  }
  const linked = new Set(config?.stages?.flat().flatMap((s) => s.checks.flatMap((c) => c.features)) ?? []);
  return {
    dir,
    error,
    features: features.map((f) => ({ ...f, covered: linked.has(f.id), last: latest[f.id] ?? null })),
    unknown: [...unknown, ...[...linked].filter((f) => !known.has(f) && !unknown.has(f))],
  };
}
