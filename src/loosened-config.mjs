import { ConfigError, CONFIG_FILE, normalize } from "./config.mjs";

const BUDGET = /--max[ =](\d+)(?=\s|$)/g;
const COUNTS_PATHS = /^(.*\bcheck (?:comments|syntax))((?: [^ ]+)*)$/;
const PLAIN_PATH = /^(?!-)[\w./@-]+$/;
const PLAIN_COMMAND = /^[\w ./:@=,+-]+$/;
const RUNS_SCRIPTS = /(?:^|[\s&|;(])(?:npm|pnpm|yarn|bun|npm-run-all2?|run-[sp]|node --run|turbo|nx|lerna|wireit)(?:\s|$)/;
const RUNS_ELSEWHERE = /(?:^|[\s&|;(])(?:cd|turbo|nx|lerna|workspaces?)\s|\s(?:--prefix|--workspaces?|-ws?|--filter|-F|-C|--cwd|--dir|-r|--recursive)(?:[\s=]|$)/;
const SHORT_NAMES = { t: "test", tst: "test" };

const tidy = (path) => path.replace(/\/+$/, "");
const under = (path, folder) => tidy(folder) === "." || tidy(path) === tidy(folder) || tidy(path).startsWith(`${tidy(folder)}/`);
const missingFrom = (before, now) => before.filter((x) => !now.includes(x));
const sameSet = (a, b) => !missingFrom(a, b).length && !missingFrom(b, a).length;
const show = (command) => JSON.stringify(command);

const withoutBudgets = (run) => run.replace(BUDGET, "--max");
const budgetsIn = (run) => [...run.matchAll(BUDGET)].map(([, limit]) => Number(limit));

function checksMorePaths(before, now) {
  const [was, is] = [before, now].map((run) => withoutBudgets(run).replace(/ --max(?= |$)/, "").match(COUNTS_PATHS));
  if (!was || !is || was[1] !== is[1]) return false;
  const [pathsBefore, pathsNow] = [was, is].map(([, , paths]) => paths.split(" ").filter(Boolean));
  if (!pathsNow.every((path) => PLAIN_PATH.test(path))) return false;
  return pathsBefore.length ? pathsBefore.every((path) => pathsNow.some((p) => under(path, p))) : pathsNow.length === 0;
}

function loosenedCheck(before, now, station) {
  const where = `check "${before.name}" in station "${station}"`;
  if (!now) return `${where} was removed`;
  if (before.run === now.run) return null;
  const [was, is] = [budgetsIn(before.run), budgetsIn(now.run)];
  const onlyBudgetsDiffer = withoutBudgets(before.run) === withoutBudgets(now.run);
  if (was.length !== is.length || (!onlyBudgetsDiffer && !checksMorePaths(before.run, now.run))) return `${where} changed from ${show(before.run)} to ${show(now.run)}`;
  const raised = was.findIndex((limit, i) => is[i] > limit);
  return raised === -1 ? null : `the limit of ${where} was raised from ${was[raised]} to ${is[raised]}`;
}

function loosenedChecks(before, now) {
  const checksOf = (config) => config.stages.flat().flatMap((s) => s.checks.map((check) => ({ ...check, station: s.id })));
  const left = checksOf(now);
  const take = (matches) => {
    const i = left.findIndex(matches);
    return i === -1 ? undefined : left.splice(i, 1)[0];
  };
  const pairs = checksOf(before).map((check) => ({ check, now: undefined }));
  const waysToMatch = [(a, b) => a.run === b.run && a.name === b.name, (a, b) => a.run === b.run, (a, b) => a.name === b.name && a.station === b.station, (a, b) => a.name === b.name];
  for (const matches of waysToMatch) for (const pair of pairs) pair.now ??= take((c) => matches(pair.check, c));
  return pairs.map(({ check, now: match }) => loosenedCheck(check, match, check.station));
}

const forbids = (target, wider) => target === wider || (wider.endsWith("*") ? target.startsWith(wider.slice(0, -1)) : !target.includes(":") && under(target, wider));

function dropped(before, now) {
  if (before.type === "pattern") return before.paths.filter((path) => !now.paths.some((p) => under(path, p)));
  return before.cannotImport.filter((target) => !now.cannotImport.some((t) => forbids(target, t)));
}

function loosenedRule(before, now) {
  const rule = `rule "${before.id}"`;
  if (!now) return [`${rule} was removed`];
  if (now.type !== before.type) return [`${rule} changed from a ${before.type} rule to a ${now.type} rule`];
  const wider = now.allowIn.filter((path) => !before.allowIn.some((allowed) => under(path, allowed)));
  const uncovered = dropped(before, now);
  return [
    now.baseline > before.baseline && `the baseline of ${rule} was raised from ${before.baseline} to ${now.baseline}`,
    wider.length > 0 && `${rule} now allows ${wider.join(", ")}`,
    before.type === "pattern" && now.pattern !== before.pattern && `${rule} looks for ${show(now.pattern)} instead of ${show(before.pattern)}`,
    before.type === "boundary" && !under(before.from, now.from) && `${rule} covers ${show(now.from)} instead of ${show(before.from)}`,
    uncovered.length > 0 && `${rule} no longer covers ${uncovered.join(", ")}`,
  ];
}

function loosenedHook(before, now) {
  const unwatched = missingFrom(before.watch, now.watch);
  return [
    before.block && !now.block && "the hook no longer blocks failing work",
    now.maxRetries < before.maxRetries && `the hook's retries were lowered from ${before.maxRetries} to ${now.maxRetries}`,
    unwatched.length > 0 && `the hook no longer watches ${unwatched.join(", ")}`,
  ];
}

function loosenedBloat(before, now) {
  if (!before) return [];
  if (!now) return ["the bloat limits were removed"];
  const raised = (what, name) => Object.keys(before[what]).map((kind) => now[what][kind] > before[what][kind] && `the bloat ${name} for ${kind} was raised from ${before[what][kind]} to ${now[what][kind]}`);
  const dropped = before.paths.filter((path) => !now.paths.some((p) => under(path, p)));
  return [...raised("limits", "limit"), ...raised("baseline", "baseline"), dropped.length > 0 && `the bloat check no longer covers ${dropped.join(", ")}`];
}

function parse(text) {
  try {
    return normalize(JSON.parse(text));
  } catch (e) {
    if (e instanceof ConfigError || e instanceof SyntaxError) return null;
    throw e;
  }
}

export function loosenedConfig(textBefore, textNow) {
  const before = textBefore && parse(textBefore);
  if (!before) return [];
  if (textNow === null) return [`${CONFIG_FILE} was deleted, so nothing is checked`];
  const now = parse(textNow);
  if (!now) return [`${CONFIG_FILE} no longer works, so nothing is checked`];
  const aliases = Object.entries(before.aliases).flat();
  const listAliases = (config) => Object.entries(config.aliases).map(([name, path]) => `${name} to ${path}`).join(", ") || "none";
  const aliasesChanged = before.rules.some((r) => r.type === "boundary") && !sameSet(aliases, Object.entries(now.aliases).flat());
  return [
    ...loosenedChecks(before, now),
    ...before.rules.flatMap((rule) => loosenedRule(rule, now.rules.find((r) => r.id === rule.id))),
    ...loosenedHook(before.hook, now.hook),
    ...loosenedBloat(before.bloat, now.bloat),
    aliasesChanged && `the import aliases, which decide what the import rules see, changed from ${listAliases(before)} to ${listAliases(now)}`,
  ].filter(Boolean);
}

export const commandsIn = (text) => (text && parse(text)?.stages.flat().flatMap((s) => s.checks.map((c) => c.run))) || [];
export const hookIn = (text) => (text && parse(text)?.hook) || null;

function scriptsOf(text) {
  try {
    return JSON.parse(text)?.scripts ?? {};
  } catch (e) {
    if (e instanceof SyntaxError) return {};
    throw e;
  }
}

function namedScripts(command, scripts) {
  if (!RUNS_SCRIPTS.test(command)) return [];
  const words = command.split(/[\s"'&|;()]+/).map((word) => SHORT_NAMES[word] ?? word);
  const matches = words.map((word) => (word.includes("*") ? new RegExp(`^${word.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, ".*")}$`) : word));
  return Object.keys(scripts).filter((name) => typeof scripts[name] === "string" && matches.some((m) => (m instanceof RegExp ? m.test(name) : m === name)));
}

export function scriptsUsed(commands, packages) {
  const used = new Map();
  const follow = (command, home) => {
    const places = RUNS_ELSEWHERE.test(command) ? [...packages.keys()] : [home];
    for (const file of places) {
      const scripts = packages.get(file) ?? {};
      for (const called of namedScripts(command, scripts)) {
        for (const name of [`pre${called}`, called, `post${called}`]) {
          const id = `${file}\0${name}`;
          if (typeof scripts[name] !== "string" || used.has(id)) continue;
          used.set(id, { file, name, run: scripts[name] });
          follow(scripts[name], file);
        }
      }
    }
  };
  for (const command of commands) follow(command, "package.json");
  return [...used.values()];
}

export const packagesIn = (texts) => new Map([...texts].map(([file, text]) => [file, scriptsOf(text)]));

function onlyDoesMore(before, now) {
  const extra = now.startsWith(`${before} && `) && now.slice(before.length + 4);
  return Boolean(extra) && extra.split(" && ").every((command) => PLAIN_COMMAND.test(command) && command.trim());
}

export function loosenedScripts(used, packagesNow) {
  return used.flatMap(({ file, name, run }) => {
    const script = `the "${name}" script in ${file}, which a check runs,`;
    const now = packagesNow.get(file)?.[name];
    if (typeof now !== "string") return [`${script} was removed`];
    return now === run || onlyDoesMore(run, now) ? [] : [`${script} changed from ${show(run)} to ${show(now)}`];
  });
}
