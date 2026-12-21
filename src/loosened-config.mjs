import { ConfigError, CONFIG_FILE, normalize } from "./config.mjs";

const BUDGET = /--max[ =](\d+)/;
const COUNTS_PATHS = /\bcheck (?:comments|syntax)\b/;
const PLAIN_PATH = /^[\w./@-]+$/;
const RUNS_SCRIPT = /\b(?:npm|pnpm|yarn|bun)(?: run)?((?: -{1,2}[\w=-]+)*) ([\w:.-]+)/g;

const under = (path, folder) => folder === "." || path === folder || path.startsWith(`${folder.replace(/\/+$/, "")}/`);
const missingFrom = (before, now) => before.filter((x) => !now.includes(x));
const sameSet = (a, b) => !missingFrom(a, b).length && !missingFrom(b, a).length;
const show = (command) => `"${command}"`;

function checksOnlyMore(before, now) {
  if (!COUNTS_PATHS.test(before)) return false;
  const words = (command) => command.replace(BUDGET, "").split(/\s+/).filter(Boolean);
  const [a, b] = [words(before), words(now)];
  const start = a.findIndex((word) => word === "comments" || word === "syntax") + 1;
  const sameCommand = a.slice(0, start).join(" ") === b.slice(0, start).join(" ");
  const everywhere = a.length === start;
  return sameCommand && b.slice(start).every((word) => PLAIN_PATH.test(word)) && (everywhere ? b.length === start : !missingFrom(a.slice(start), b.slice(start)).length);
}

function loosenedCheck(before, now, station) {
  const where = `check "${before.name}" in station "${station}"`;
  if (!now) return `${where} was removed`;
  if (before.run === now.run) return null;
  const [was, is] = [before.run, now.run].map((run) => run.match(BUDGET)?.[1]);
  const isOnlyTheBudget = checksOnlyMore(before.run, now.run) || before.run.replace(BUDGET, "") === now.run.replace(BUDGET, "");
  if (!isOnlyTheBudget || (was === undefined) !== (is === undefined)) return `${where} changed from ${show(before.run)} to ${show(now.run)}`;
  return Number(is) > Number(was) ? `the limit of ${where} was raised from ${was} to ${is}` : null;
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

function loosenedRule(before, now) {
  const rule = `rule "${before.id}"`;
  if (!now) return [`${rule} was removed`];
  const wider = now.allowIn.filter((path) => !before.allowIn.some((allowed) => under(path, allowed)));
  const looksFor = before.type === "pattern" ? ["pattern"] : ["from"];
  const covers = before.type === "pattern" ? "paths" : "cannotImport";
  const dropped = now.type === before.type ? missingFrom(before[covers], now[covers]).filter((path) => covers !== "paths" || !now.paths.some((p) => under(path, p))) : [];
  return [
    now.baseline > before.baseline && `the baseline of ${rule} was raised from ${before.baseline} to ${now.baseline}`,
    wider.length > 0 && `${rule} now allows ${wider.join(", ")}`,
    (now.type !== before.type || looksFor.some((key) => now[key] !== before[key])) && `${rule} looks for something else`,
    dropped.length > 0 && `${rule} no longer covers ${dropped.join(", ")}`,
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
  const aliasesChanged = before.rules.some((r) => r.type === "boundary") && !sameSet(aliases, Object.entries(now.aliases).flat());
  return [
    ...loosenedChecks(before, now),
    ...before.rules.flatMap((rule) => loosenedRule(rule, now.rules.find((r) => r.id === rule.id))),
    ...loosenedHook(before.hook, now.hook),
    ...loosenedBloat(before.bloat, now.bloat),
    aliasesChanged && "the import aliases changed, which decides what the import rules see",
  ].filter(Boolean);
}

export const commandsIn = (text) => (text && parse(text)?.stages.flat().flatMap((s) => s.checks.map((c) => c.run))) || [];
export const hookIn = (text) => (text && parse(text)?.hook) || null;

function scriptsOf(text) {
  try {
    return JSON.parse(text)?.scripts ?? {};
  } catch {
    return {};
  }
}

function scriptsUsed(commands, scripts, seen = new Set()) {
  for (const command of commands) {
    for (const [, , name] of command.matchAll(RUNS_SCRIPT)) {
      for (const script of [`pre${name}`, name, `post${name}`]) {
        if (typeof scripts[script] !== "string" || seen.has(script)) continue;
        seen.add(script);
        scriptsUsed([scripts[script]], scripts, seen);
      }
    }
  }
  return seen;
}

export function loosenedScripts(commands, textBefore, textNow) {
  const [before, now] = [scriptsOf(textBefore), scriptsOf(textNow)];
  return [...scriptsUsed(commands, before)].flatMap((name) => {
    if (typeof now[name] !== "string") return [`the "${name}" script in package.json, which a check runs, was removed`];
    if (now[name] === before[name] || now[name].startsWith(`${before[name]} && `)) return [];
    return [`the "${name}" script in package.json, which a check runs, changed from ${show(before[name])} to ${show(now[name])}`];
  });
}
