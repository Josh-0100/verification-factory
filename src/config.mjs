import { readFile, writeFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { measureBloat } from "./checks/bloat.mjs";
import { countComments } from "./checks/comments.mjs";
import { FACTORY } from "./self.mjs";

export const CONFIG_FILE = "factory.config.json";
export const LAYERS = ["codebase", "static", "verification", "prose", "human"];
const ID = /^[a-z0-9][a-z0-9-]*$/;

export class ConfigError extends Error {}

export const BLOAT_LIMITS = { file: 400, function: 60, depth: 4, duplicate: 10 };

function normalizeBloat(bloat) {
  if (bloat == null) return null;
  const numbers = (given = {}, defaults, least, what) => {
    const unknown = Object.keys(given).find((key) => !(key in defaults));
    if (unknown) throw new ConfigError(`"bloat.${what}" has an unknown setting "${unknown}". Use ${Object.keys(defaults).join(", ")}.`);
    const all = { ...defaults, ...given };
    const bad = Object.keys(all).find((key) => !Number.isInteger(all[key]) || all[key] < least);
    if (bad) throw new ConfigError(`"bloat.${what}.${bad}" must be a whole number, ${least} or more.`);
    return all;
  };
  const paths = [].concat(bloat.paths ?? ["."]);
  if (!paths.length || !paths.every((p) => typeof p === "string" && p)) throw new ConfigError('"bloat.paths" must be a list of files or folders.');
  return { paths, limits: numbers(bloat.limits, BLOAT_LIMITS, 1, "limits"), baseline: numbers(bloat.baseline, { file: 0, function: 0, depth: 0, duplicate: 0 }, 0, "baseline") };
}

export async function loadConfig(root) {
  let raw;
  try {
    raw = await readFile(join(root, CONFIG_FILE), "utf8");
  } catch {
    throw new ConfigError(`No ${CONFIG_FILE} in ${root}. Run "factory init" to create one.`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new ConfigError(`${CONFIG_FILE} is not valid JSON: ${e.message}`);
  }
  return normalize(parsed);
}

export function normalize(cfg) {
  if (!cfg || !Array.isArray(cfg.stages) || cfg.stages.length === 0) {
    throw new ConfigError(`${CONFIG_FILE} needs a non-empty "stages" array.`);
  }
  const seen = new Set();
  const station = (s, where) => {
    if (!s || typeof s !== "object") throw new ConfigError(`${where} must be an object.`);
    if (!ID.test(s.id ?? "")) throw new ConfigError(`${where} needs an "id" of lowercase letters, digits and hyphens.`);
    if (seen.has(s.id)) throw new ConfigError(`Station id "${s.id}" is used twice.`);
    seen.add(s.id);
    const layer = s.layer ?? "static";
    if (!LAYERS.includes(layer)) throw new ConfigError(`Station "${s.id}" has layer "${layer}". Use one of: ${LAYERS.join(", ")}.`);
    if (!Array.isArray(s.checks) || s.checks.length === 0) throw new ConfigError(`Station "${s.id}" needs at least one check.`);
    const checks = s.checks.map((c, i) => {
      if (typeof c?.run !== "string" || !c.run.trim()) throw new ConfigError(`Check ${i + 1} in station "${s.id}" needs a "run" command.`);
      const timeout = c.timeout ?? 300;
      if (!(timeout > 0)) throw new ConfigError(`Check "${c.name ?? c.run}" has an invalid timeout.`);
      const evidence = [].concat(c.evidence ?? []);
      if (evidence.some((g) => typeof g !== "string" || g.startsWith("/") || g.includes(".."))) throw new ConfigError(`Check "${c.name ?? c.run}" has an evidence path outside the project. Use paths relative to the project root.`);
      const features = [].concat(c.features ?? c.feature ?? []);
      return { name: c.name ?? c.run, run: c.run, timeout, evidence, features };
    });
    return { id: s.id, label: s.label ?? s.id, layer, checks };
  };
  const stages = cfg.stages.map((st, i) =>
    Array.isArray(st?.parallel)
      ? st.parallel.map((s, j) => station(s, `stages[${i}].parallel[${j}]`))
      : [station(st, `stages[${i}]`)],
  );
  if (stages.some((g) => g.length === 0)) throw new ConfigError("A parallel stage needs at least one station.");
  const hook = { block: cfg.hook?.block ?? true, maxRetries: cfg.hook?.maxRetries ?? 3, watch: cfg.hook?.watch ?? [] };
  if (typeof hook.block !== "boolean") throw new ConfigError('"hook.block" must be true or false.');
  if (!Number.isInteger(hook.maxRetries) || hook.maxRetries < 0) throw new ConfigError('"hook.maxRetries" must be a whole number, 0 or more.');
  if (!Array.isArray(hook.watch) || !hook.watch.every((p) => typeof p === "string" && p && !p.includes("*"))) throw new ConfigError('"hook.watch" must be a list of files or folders, like ["generated"], without "*".');
  const aliases = cfg.aliases ?? {};
  if (typeof aliases !== "object" || Array.isArray(aliases)) throw new ConfigError('"aliases" must map an import prefix to a folder, like { "@/": "src/" }.');
  const ruleIds = new Set();
  const rules = (cfg.rules ?? []).map((r, i) => {
    const where = `rules[${i}]`;
    if (!ID.test(r?.id ?? "")) throw new ConfigError(`${where} needs an "id" of lowercase letters, digits and hyphens.`);
    if (ruleIds.has(r.id)) throw new ConfigError(`Rule id "${r.id}" is used twice.`);
    ruleIds.add(r.id);
    if (typeof r.message !== "string" || r.message.trim().length < 10) throw new ConfigError(`Rule "${r.id}" needs a "message" that tells the agent what to do instead.`);
    const baseline = r.baseline ?? 0;
    if (!Number.isInteger(baseline) || baseline < 0) throw new ConfigError(`Rule "${r.id}" has an invalid baseline. Use a whole number, 0 or more.`);
    const allowIn = r.allowIn ?? [];
    if (r.type === "boundary") {
      if (typeof r.from !== "string") throw new ConfigError(`Boundary rule "${r.id}" needs "from": the folder or file it applies to.`);
      const cannotImport = [].concat(r.cannotImport ?? []);
      if (!cannotImport.length) throw new ConfigError(`Boundary rule "${r.id}" needs "cannotImport": folders, files or packages, or "npm:*" for any package.`);
      return { id: r.id, type: "boundary", from: r.from, cannotImport, allowIn, message: r.message, baseline };
    }
    if (r.type === "pattern") {
      try {
        new RegExp(r.pattern);
      } catch (e) {
        throw new ConfigError(`Pattern rule "${r.id}" has an invalid "pattern": ${e.message}`);
      }
      if (typeof r.pattern !== "string" || !r.pattern) throw new ConfigError(`Pattern rule "${r.id}" needs a "pattern".`);
      return { id: r.id, type: "pattern", pattern: r.pattern, paths: [].concat(r.paths ?? ["."]), allowIn, message: r.message, baseline };
    }
    throw new ConfigError(`Rule "${r.id}" needs "type": "boundary" or "pattern".`);
  });
  if (cfg.features != null && typeof cfg.features !== "string") throw new ConfigError('"features" must be the path of a folder of feature-map markdown files.');
  const bloat = normalizeBloat(cfg.bloat);
  return { name: cfg.name ?? "project", stages, hook, aliases, rules, ...(bloat && { bloat }), features: cfg.features ?? null };
}

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

export async function detectConfig(root) {
  let pkg = {};
  try {
    pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  } catch {}
  const scripts = pkg.scripts ?? {};
  const pm = (await exists(join(root, "pnpm-lock.yaml"))) ? "pnpm" : (await exists(join(root, "yarn.lock"))) ? "yarn" : "npm";
  const script = (name) => (pm === "npm" ? `npm run ${name}` : `${pm} ${name}`);
  const staticChecks = [];
  if (scripts.lint) staticChecks.push({ name: "lint", run: script("lint") });
  const typeScript = ["typecheck", "type-check", "types", "tsc"].find((n) => scripts[n]);
  if (typeScript) staticChecks.push({ name: "types", run: script(typeScript) });
  else if (await exists(join(root, "tsconfig.json"))) staticChecks.push({ name: "types", run: "npx tsc --noEmit" });
  if (scripts.test && !/no test specified/.test(scripts.test)) staticChecks.push({ name: "tests", run: pm === "npm" ? "npm test" : `${pm} test` });

  const stages = [{ id: "codebase", label: "Architecture rules", layer: "codebase", checks: [{ name: "rules", run: `${FACTORY} check rules` }] }];
  if (staticChecks.length) stages.push({ id: "static", label: "Static orbit", layer: "static", checks: staticChecks });
  const belt = [];
  if (scripts.verify) belt.push({ id: "runtime", label: "Runtime check", layer: "verification", checks: [{ name: "verify", run: script("verify") }] });
  if (scripts.model) belt.push({ id: "formal", label: "Formal check", layer: "verification", checks: [{ name: "model", run: script("model") }] });
  if (belt.length === 1) stages.push(belt[0]);
  if (belt.length > 1) stages.push({ parallel: belt });

  const dirs = [];
  for (const d of ["src", "app", "lib", "pages", "components"]) if (await exists(join(root, d))) dirs.push(d);
  const scan = dirs.length ? dirs : ["."];
  const { total } = await countComments(root, scan);
  stages.push({
    id: "sweep",
    label: "Debris sweep",
    layer: "prose",
    checks: [{ name: "comment budget", run: `${FACTORY} check comments --max ${total} ${scan.join(" ")}` }],
  });
  const bloat = { paths: scan, limits: BLOAT_LIMITS };
  const { fileCount, kinds } = await measureBloat(root, bloat);
  if (fileCount) {
    bloat.baseline = Object.fromEntries(Object.entries(kinds).map(([kind, { total }]) => [kind, total]));
    stages.at(-1).checks.push({ name: "bloat", run: `${FACTORY} check bloat` });
  }
  const aliases = {};
  try {
    const ts = JSON.parse((await readFile(join(root, "tsconfig.json"), "utf8")).replace(/^\s*\/\/.*$/gm, ""));
    for (const [k, v] of Object.entries(ts.compilerOptions?.paths ?? {})) {
      if (k.endsWith("/*") && v[0]?.endsWith("/*")) aliases[k.slice(0, -1)] = v[0].slice(0, -1).replace(/^\.\//, "");
    }
  } catch {}
  return { name: pkg.name ?? root.split("/").pop(), aliases, rules: [], ...(fileCount && { bloat }), stages, hook: { block: true, maxRetries: 3 } };
}

export async function lintSuggestion(root) {
  const pkg = await readFile(join(root, "package.json"), "utf8").then(JSON.parse).catch(() => ({}));
  const packages = { ...pkg.dependencies, ...pkg.devDependencies };
  const isTypeScript = "typescript" in packages || (await exists(join(root, "tsconfig.json")));
  if (!isTypeScript || "@cloudflare/oxlint-config" in packages) return null;
  return "This is a TypeScript project. For stricter lint rules, consider @cloudflare/oxlint-config.\nIts README has the install steps: https://www.npmjs.com/package/@cloudflare/oxlint-config\nThen add its lint command to factory.config.json as a check.";
}

export async function writeConfig(root, cfg) {
  normalize(cfg);
  await writeFile(join(root, CONFIG_FILE), JSON.stringify(cfg, null, 2) + "\n");
}

const isOwnCheckout = (dir) => stat(join(dir, ".git")).then(() => true, () => false);

export async function listSourceFiles(root, dirs, exts) {
  const out = [];
  const skip = new Set(["node_modules", ".git", ".factory", ".next", "dist", "build", "coverage"]);
  const walk = async (rel) => {
    let entries;
    try {
      entries = await readdir(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (skip.has(e.name)) continue;
      const p = rel === "." ? e.name : join(rel, e.name);
      if (e.isDirectory()) {
        if (!(await isOwnCheckout(join(root, p)))) await walk(p);
      }
      else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
    }
  };
  for (const d of dirs) {
    const s = await stat(join(root, d)).catch(() => null);
    if (s?.isFile()) out.push(d);
    else if (s) await walk(d);
  }
  return out.sort();
}
