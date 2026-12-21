import { basename, extname } from "node:path";
import { bracketPairs, codeOnly } from "./checks/read-code.mjs";

const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|specs?|e2e)\/.*\.\w+$|[._-](?:test|spec)\.\w+$|(?:^|\/)tests?\.[mc]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$/;
const NAMED_AS_TEST = /(?:^|[._-])(?:test|spec)s?(?:[._-]|$)|(?:Tests?|Spec|IT)$/;
const JAVASCRIPT = /\.[mc]?[jt]sx?$/;
const CODE = /\.(?:py|rb|go|rs|java|kts?|php|cs|swift|exs?|dart|scala|sh|bats|c|cc|cpp|lua|clj|hs)$/;

const TEST_WORDS = "test|it|specify|xit|xtest|fit|describe|suite|context|xdescribe|fdescribe|xcontext";
const DECLARES = new RegExp(`(?<![\\w$.])((?:(?:t|tt|ctx|tap|Deno|QUnit)\\.)?(?:${TEST_WORDS}))((?:\\.\\w+)*)\\s*(?=[(<\`])`, "g");
const GROUP = /describe|suite|context/;
const MODIFIERS = new Set(["skip", "only", "todo", "each", "for", "concurrent", "sequential", "serial", "parallel", "fails", "failing", "fail", "fixme", "skipIf", "runIf", "describe", "ignore"]);
const TAKES_A_VALUE_FIRST = /\.(?:each|for|skipIf|runIf)$/;
const SKIPS = /\.(?:skip|todo|skipIf|runIf|fixme|ignore)\b/;
const EXPECTS_FAILURE = /\.(?:fails|failing|fail)\b/;
const STATEMENT = /\.(?:skip|fixme|fail)$/;
const SWITCHED_ON = (name) => new RegExp(`[{,]\\s*${name}\\b(?!\\s*:\\s*(?:false|undefined|null|0)\\b)`);

const ASSERTS = /\b(?:assert|expect|should)(?:[A-Z_]\w*)?\s*[.(<]|\bt\.(?:is|not|ok|notOk|true|false|truthy|falsy|equals?|notEquals?|same|strictSame|strictEqual|deepEquals?|like|match|matches|throws|rejects|doesNotThrow|regex|snapshot|pass|fail|assert)\s*[.(]/;
const ASSERTION_IMPORT = /(?:import\s*\{([^}]*)\}\s*from|(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:await\s+import|require)\s*\()\s*["'][^"'\n]*(?:assert|expect|chai|should)[^"'\n]*["']/g;
const HELPER = /\bfunction\s*\*?\s*(\w+)|\b(?:const|let|var)\s+(\w+)\s*(?::[^=;]*)?=\s*(?=(?:async\s*)?(?:\(|\w+\s*=>|function\b|<))/g;
const ALIKE = 0.5;

export const isTestFile = (path) => TEST_FILE.test(path);
export const isReadableTest = (path) => JAVASCRIPT.test(path);
export const isOtherTest = (path) => CODE.test(path) && (NAMED_AS_TEST.test(basename(path, extname(path))) || path.endsWith(".bats") || /(?:^|\/)tests\/[^/]+\.rs$/.test(path));

const skipSpace = (code, at) => at + code.slice(at).match(/^\s*/)[0].length;
const callsOneOf = (names) => (names.length ? new RegExp(`(?<![\\w$])(?:${names.map((n) => n.replace(/\$/g, "\\$")).join("|")})\\s*\\(`) : /(?!)/);

function statementAt(code, start, pairs) {
  for (let i = start; i < code.length; i++) {
    if ("([{".includes(code[i])) i = pairs.get(i) ?? code.length;
    else if (code[i] === ";" || (code[i] === "\n" && code[skipSpace(code, i)] !== ".")) return code.slice(start, i);
    else if (")]}".includes(code[i])) return code.slice(start, i);
  }
  return code.slice(start);
}

export function assertingHelpers(text, file) {
  const code = codeOnly(text, file);
  const pairs = bracketPairs(code);
  const imported = [...text.matchAll(ASSERTION_IMPORT)].flatMap(([, a, b]) => (a ?? b).split(",").map((name) => name.trim().split(/\s+as\s+|\s*:\s*/).at(-1)).filter((name) => /^[\w$]+$/.test(name)));
  const helpers = [...code.matchAll(HELPER)].map((m) => {
    const from = m.index + m[0].length;
    if (!m[1]) return { name: m[2], body: statementAt(code, from, pairs) };
    const parameters = code.indexOf("(", from);
    const body = code.indexOf("{", pairs.get(parameters) ?? from);
    return { name: m[1], body: code.slice(from, pairs.get(body) ?? code.length) };
  });
  const names = new Set(imported);
  for (let grew = true; grew; ) {
    const calls = callsOneOf([...names]);
    const found = helpers.filter(({ name, body }) => !names.has(name) && (ASSERTS.test(body) || calls.test(body)));
    for (const { name } of found) names.add(name);
    grew = found.length > 0;
  }
  return [...names];
}

function argumentsOf(code, open, pairs) {
  const close = pairs.get(open) ?? code.length;
  const found = [];
  let start = open + 1;
  for (let i = open + 1; i < close; i++) {
    if ("([{".includes(code[i])) i = Math.min(pairs.get(i) ?? close, close);
    else if (code[i] === ",") {
      found.push([start, i]);
      start = i + 1;
    }
  }
  if (code.slice(start, close).trim()) found.push([start, close]);
  return { close, args: found };
}

function openingOf(text, code, m, pairs) {
  let at = m.index + m[0].length;
  const skipGenerics = () => {
    if (code[at] !== "<") return;
    for (let i = at, depth = 0; i < code.length; i++) {
      if (code[i] === "<") depth++;
      if (code[i] === ">" && code[i - 1] !== "=" && --depth === 0) {
        at = skipSpace(code, i + 1);
        return;
      }
    }
  };
  skipGenerics();
  if (TAKES_A_VALUE_FIRST.test(m[2])) {
    if (code[at] !== "(") return -1;
    at = skipSpace(code, (pairs.get(at) ?? code.length) + 1);
    skipGenerics();
  }
  return code[at] === "(" && text[at] === "(" ? at : -1;
}

const isFunction = (text) => /=>|\bfunction\b/.test(text);

function declarationAt(text, code, m, pairs) {
  const [, word, modifiers] = m;
  if (modifiers.split(".").slice(1).some((name) => !MODIFIERS.has(name))) return null;
  const open = openingOf(text, code, m, pairs);
  if (open === -1) return null;
  const { close, args } = argumentsOf(code, open, pairs);
  const parts = args.map(([from, to]) => ({ text: text.slice(from, to).trim(), code: code.slice(from, to) }));
  const [first, ...others] = parts;
  const isNamed = /^["'`]/.test(first?.text ?? "");
  const hasCallback = others.some((part) => isFunction(part.code)) && !isFunction(first.code);
  const isUnnamed = parts.length === 1 && !modifiers && isFunction(first.code) && !word.startsWith("t.");
  const isStatement = !isNamed && !hasCallback && !isUnnamed;
  if (isStatement && !STATEMENT.test(modifiers)) return null;
  const name = isNamed ? first.text.slice(1, -1) : isUnnamed ? "unnamed" : (first?.text ?? "").split("\n")[0].slice(0, 80);
  return { start: m.index, end: close + 1, open, word, modifiers, name, isStatement, isGroup: GROUP.test(word + modifiers), parts };
}

function withoutInner(code, from, to, inner) {
  let kept = code.slice(from, to);
  for (const { start, end } of inner) kept = kept.slice(0, start - from) + " ".repeat(end - start) + kept.slice(end - from);
  return kept;
}

function beforeEarlyReturn(code) {
  const opening = code.search(/(?:=>|\))\s*\{/);
  if (opening === -1) return code;
  const body = code.indexOf("{", opening);
  const pairs = bracketPairs(code);
  for (let i = body + 1; i < (pairs.get(body) ?? code.length); i++) {
    if ("([{".includes(code[i])) i = pairs.get(i) ?? code.length;
    else if (/^return\b/.test(code.slice(i, i + 7)) && /[{;}]\s*$/.test(code.slice(Math.max(0, i - 200), i))) return code.slice(0, i) + statementAt(code, i, pairs);
  }
  return code;
}

function linesOf(text, name) {
  const lines = text.replace(name, "").split("\n").map((line) => line.trim());
  return new Set(lines.filter((line, i) => line.length > 3 && !(i === 0 && /[{(]$/.test(line))));
}

export function testsIn(file, text, helpers = []) {
  const code = codeOnly(text, file);
  const pairs = bracketPairs(code);
  const all = [...code.matchAll(DECLARES)].map((m) => declarationAt(text, code, m, pairs)).filter(Boolean);
  const declared = all.filter((d) => !d.isStatement);
  const callsHelper = callsOneOf(helpers);
  const insideOf = (outer) => declared.filter((d) => d !== outer && d.start > outer.start && d.end <= outer.end);
  const described = declared.map((d) => {
    const inner = insideOf(d);
    const own = withoutInner(code, d.open, d.end, inner.filter((a) => !inner.some((b) => b !== a && b.start < a.start && b.end >= a.end)));
    const context = d.parts.map((part) => part.code.match(/^\s*(?:async\s*)?(?:function\s*\w*\s*)?\(?\s*(\w+)\s*(?:[:,)]|=>)/)?.[1]).find(Boolean) ?? "t";
    const skipsItself = new RegExp(`(?<![\\w$.])(?:${context}|t|ctx|context|this|test|it)\\.(?:skip|todo|fixme)\\s*\\(`);
    const options = d.parts.slice(1).filter((part) => !isFunction(part.code)).map((part) => part.code).join(" ");
    const runs = beforeEarlyReturn(code.slice(d.open, d.end));
    return {
      file,
      name: d.name,
      isGroup: d.isGroup,
      isTable: /\.(?:each|for)\b/.test(d.modifiers),
      isSkipped: SKIPS.test(d.modifiers) || /(?:^|\.)x/.test(d.word) || SWITCHED_ON("skip").test(options) || SWITCHED_ON("todo").test(options) || skipsItself.test(own),
      expectsFailure: EXPECTS_FAILURE.test(d.modifiers) || SWITCHED_ON("fails").test(options),
      isAlone: /\.only\b/.test(d.modifiers) || /(?:^|\.)f(?:it|describe)$/.test(d.word) || SWITCHED_ON("only").test(options),
      asserts: ASSERTS.test(runs) || callsHelper.test(runs),
      lines: linesOf(text.slice(d.open + 1, d.end), d.name),
      span: [d.start, d.end],
      within: [],
    };
  });
  const isLoose = (d) => !declared.some((other) => other.start < d.start && other.end >= d.end);
  const skipsTheFile = all.some((d) => d.isStatement && isLoose(d));
  const whole = skipsTheFile && { file, name: "the whole file", isGroup: true, isSkipped: true, lines: new Set(), span: [0, text.length], within: [] };
  const found = whole ? [whole, ...described] : described;
  for (const test of found) test.within = found.filter((outer) => outer !== test && outer.span[0] <= test.span[0] && outer.span[1] >= test.span[1]);
  return found;
}

function likeness(a, b) {
  return [...a.lines].filter((line) => b.lines.has(line)).length / Math.max(1, a.lines.size);
}

function pairUp(before, now) {
  const fresh = new Set(now);
  const pairs = before.map((test) => ({ test, now: null }));
  const match = (accepts) => {
    for (const pair of pairs) {
      if (pair.now) continue;
      const found = [...fresh].find((candidate) => candidate.isGroup === pair.test.isGroup && accepts(pair.test, candidate));
      if (!found) continue;
      pair.now = found;
      fresh.delete(found);
    }
  };
  match((a, b) => a.file === b.file && a.name === b.name);
  match((a, b) => a.name === b.name);
  match((a, b) => a.file === b.file && likeness(a, b) >= ALIKE);
  match((a, b) => likeness(a, b) > ALIKE);
  return { pairs, fresh };
}

export function compareTests(before, now, isRun = () => true) {
  const loosened = [];
  const replaced = [];
  const { pairs, fresh } = pairUp(before, now);
  const called = (test) => `"${test.name}" in ${test.file}`;
  const wasSkipped = new Map(pairs.filter((pair) => pair.now).map((pair) => [pair.now, pair.test.isSkipped]));
  const newlySkippedGroups = now.filter((test) => test.isGroup && test.isSkipped && !wasSkipped.get(test));
  for (const group of newlySkippedGroups) loosened.push(`the group ${called(group)} is skipped`);

  for (const { test, now: match } of pairs) {
    if (test.isGroup) {
      if (match?.isAlone && !test.isAlone) loosened.push(`${called(match)} is marked "only", so other tests don't run`);
      continue;
    }
    const ranBefore = !test.isSkipped && !test.within.some((outer) => outer.isSkipped);
    if (match) {
      const isCovered = match.within.some((outer) => newlySkippedGroups.includes(outer));
      if (ranBefore && !isCovered && (match.isSkipped || match.within.some((outer) => outer.isSkipped))) loosened.push(`test ${called(match)} is now skipped`);
      if (match.expectsFailure && !test.expectsFailure) loosened.push(`test ${called(match)} is now expected to fail`);
      if (test.asserts && !match.asserts) loosened.push(`test ${called(match)} no longer checks anything`);
      if (match.isAlone && !test.isAlone) loosened.push(`${called(match)} is marked "only", so other tests don't run`);
      if (match.file !== test.file && isRun(test.file) && !isRun(match.file)) loosened.push(`test ${called(test)} moved to ${match.file}, which the checks don't run`);
      continue;
    }
    const instead = [...fresh].find((t) => t.file === test.file && !t.isGroup && t.asserts && !t.isSkipped);
    if (!instead) {
      if (ranBefore) loosened.push(`test ${called(test)} was deleted`);
      continue;
    }
    if (!instead.isTable) fresh.delete(instead);
    replaced.push(`test ${called(test)} was replaced by "${instead.name}"`);
  }
  for (const test of fresh) if (test.isAlone) loosened.push(`${called(test)} is marked "only", so other tests don't run`);
  return { loosened, replaced };
}
