const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|specs?|e2e)\/.*\.\w+$|[._-](?:test|spec)\.\w+$|(?:^|\/)test_[^/]+\.py$/;
const JAVASCRIPT = /\.[mc]?[jt]sx?$/;
const DECLARES = /^([ \t]*)(?:for\s*\(.*\)\s*\{?\s*)?(?:await\s+|return\s+)?((?:\w+\.)?(?:test|it|describe|suite|xit|xtest|xdescribe|fit|fdescribe))((?:\.\w+)*)\s*\(/gm;
const QUOTED = /^\s*(["'`])((?:\\[^]|(?!\1)[^])*)\1/;
const ASSERTS = /\b(?:assert|expect|should)\b|\bt\.(?:is|ok|true|deepEqual|throws|assert)\b/;
const NAMED_FUNCTION = /^(?:export\s+)?(?:async\s+)?(?:function\s+|const\s+|let\s+)(\w+)/;
const ALIKE = 0.5;

export const isTestFile = (path) => TEST_FILE.test(path);
export const isReadableTest = (path) => JAVASCRIPT.test(path);

const withoutBlockComments = (text) => text.replace(/^[ \t]*\/\*[^]*?\*\//gm, "");

export function assertingHelpers(text) {
  const starts = text.split(/^(?=\S)/m);
  return starts.filter((part) => ASSERTS.test(part)).flatMap((part) => part.match(NAMED_FUNCTION)?.[1] ?? []);
}

export function testsIn(file, original, helpers = []) {
  const text = withoutBlockComments(original);
  const found = [...text.matchAll(DECLARES)];
  const callsHelper = helpers.length ? new RegExp(`\\b(?:${helpers.join("|")})\\(`) : /(?!)/;
  return found.map((m, i) => {
    const [, indent, kind, modifiers] = m;
    const next = found.slice(i + 1).find((n) => n[1].length <= indent.length);
    const body = text.slice(m.index + m[0].length, next?.index);
    const opening = body.split(/=>|\bfunction\b/)[0];
    return {
      file,
      name: body.match(QUOTED)?.[2] ?? body.split("\n")[0].trim().slice(0, 80),
      isGroup: /describe|suite/.test(kind),
      isSkipped: /\.(?:skip|todo|skipIf|runIf|fixme)\b/.test(modifiers) || kind.startsWith("x") || /\b(?:skip|todo)\s*:(?!\s*false)/.test(opening) || (!/describe|suite/.test(kind) && /^\s*(?:t|this|test|it)\.skip\(/m.test(body)),
      isAlone: /\.only\b/.test(modifiers) || /^f(?:it|describe)$/.test(kind) || /\bonly\s*:\s*true/.test(opening),
      asserts: ASSERTS.test(body) || callsHelper.test(body),
      lines: new Set(body.split("\n").slice(1).map((line) => line.trim()).filter((line) => line.length > 3)),
    };
  });
}

function likeness(a, b) {
  const shared = [...a.lines].filter((line) => b.lines.has(line)).length;
  return shared / Math.max(1, Math.min(a.lines.size, b.lines.size));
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
  match((a, b) => likeness(a, b) >= ALIKE);
  return { pairs, fresh };
}

export function compareTests(before, now) {
  const loosened = [];
  const replaced = [];
  const { pairs, fresh } = pairUp(before, now);
  const called = (test) => `"${test.name}" in ${test.file}`;
  for (const { test, now: match } of pairs) {
    if (match) {
      if (match.isSkipped && !test.isSkipped) loosened.push(`test ${called(match)} is now skipped`);
      if (test.asserts && !match.asserts && !test.isGroup) loosened.push(`test ${called(match)} no longer checks anything`);
      if (match.isAlone && !test.isAlone) loosened.push(`${called(match)} is marked "only", so other tests don't run`);
      continue;
    }
    if (test.isGroup) continue;
    const instead = [...fresh].find((t) => t.file === test.file && !t.isGroup && t.asserts && !t.isSkipped);
    if (!instead) {
      if (!test.isSkipped) loosened.push(`test ${called(test)} was deleted`);
      continue;
    }
    fresh.delete(instead);
    replaced.push(`test ${called(test)} was replaced by "${instead.name}"`);
  }
  for (const test of fresh) {
    if (test.isAlone) loosened.push(`${called(test)} is marked "only", so other tests don't run`);
    if (test.isGroup && test.isSkipped) loosened.push(`the group ${called(test)} is skipped`);
  }
  return { loosened, replaced };
}
