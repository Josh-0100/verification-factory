import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CONFIG_FILE, normalize } from "./config.mjs";
import { evaluateRules } from "./checks/rules.mjs";
import { countComments } from "./checks/comments.mjs";
import { KINDS, measureBloat } from "./checks/bloat.mjs";

const BUDGET = /(check comments --max )(\d+)((?: [^\s&|;]+)*)/;

async function missingPaths(root, paths) {
  const found = await Promise.all(paths.map((path) => stat(join(root, path)).then(() => true, () => false)));
  return paths.filter((_, i) => !found[i]);
}

export async function ratchet(root) {
  const file = join(root, CONFIG_FILE);
  const raw = JSON.parse(await readFile(file, "utf8"));
  const config = normalize(raw);
  const changes = [];
  const held = [];

  const results = await evaluateRules(root, config);
  for (const r of results) {
    const entry = raw.rules.find((x) => x.id === r.id);
    const before = entry.baseline ?? 0;
    if (r.count < before) {
      entry.baseline = r.count;
      changes.push(`rule ${r.id}: baseline ${before} → ${r.count}`);
    } else if (r.count > before) held.push(`rule ${r.id}: ${r.count} found, over its baseline of ${before}. Fix the code; baselines only go down.`);
  }

  if (config.bloat) {
    const { kinds: measured } = await measureBloat(root, config.bloat);
    const missing = await missingPaths(root, config.bloat.paths);
    if (missing.length) held.push(`bloat: "bloat.paths" names ${missing.join(", ")}, which doesn't exist. Fix that first, or the count is too low.`);
    for (const kind of missing.length ? [] : KINDS) {
      const { total } = measured[kind];
      const before = config.bloat.baseline[kind];
      if (total < before) {
        raw.bloat.baseline[kind] = total;
        changes.push(`bloat ${kind}: baseline ${before} → ${total}`);
      } else if (total > before) held.push(`bloat ${kind}: ${total} found, over its baseline of ${before}. Fix the code; baselines only go down.`);
    }
  }

  const stations = raw.stages.flatMap((s) => s.parallel ?? [s]);
  for (const s of stations) {
    for (const c of s.checks) {
      const m = c.run.match(BUDGET);
      if (!m) continue;
      const before = Number(m[2]);
      const paths = m[3].trim().split(/\s+/).filter(Boolean);
      const { total } = await countComments(root, paths.length ? paths : ["."]);
      if (total < before) {
        c.run = c.run.replace(BUDGET, `$1${total}$3`);
        changes.push(`comment budget in "${s.id}": ${before} → ${total}`);
      } else if (total > before) held.push(`comment budget in "${s.id}": ${total} found, over its budget of ${before}. Remove comments; budgets only go down.`);
    }
  }

  if (changes.length) await writeFile(file, JSON.stringify(raw, null, 2) + "\n");
  return { changes, held };
}
