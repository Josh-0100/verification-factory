import { bracketPairs, codeOnly } from "./read-code.mjs";

const CONDITIONS = new Set(["if", "for", "while", "switch", "catch", "with"]);
const OPENS_A_BLOCK = new Set(["else", "try", "do", "finally", "catch"]);
const CONTINUES_A_TYPE = /^(?:[|&?:.]|(?:is|extends|asserts|keyof|typeof|readonly|infer|unique|new|abstract)\b)/;
const CONTINUES_A_LINE = /^[.?:&|+\-*/,<>=%]/;
const ENDS_OPEN = /[=?:&|+\-*/,<>(%]$/;

const skipSpace = (code, at) => {
  let i = at;
  while (i < code.length && /\s/.test(code[i])) i++;
  return i;
};
const lastBefore = (code, at) => {
  let i = at - 1;
  while (i >= 0 && /\s/.test(code[i])) i--;
  return i;
};
const wordBefore = (code, at) => code.slice(Math.max(0, at - 120), at).trimEnd().match(/[\w$#]+$/)?.[0];

function endOfAngles(code, at, pairs) {
  let depth = 0;
  for (let i = at; i < code.length; i++) {
    if (code[i] === "<") depth++;
    else if (code[i] === ">" && code[i - 1] !== "=" && --depth === 0) return i + 1;
    else if ("([{".includes(code[i])) i = pairs.get(i) ?? code.length;
    else if (")]};".includes(code[i])) return null;
  }
  return null;
}

function endOfType(code, start, pairs) {
  let i = skipSpace(code, start);
  let wantsMore = true;
  let afterParameters = false;
  while (i < code.length) {
    const joins = afterParameters && code.startsWith("=>", i) ? "=>" : code.slice(i, i + 12).match(CONTINUES_A_TYPE)?.[0];
    afterParameters = wantsMore && code[i] === "(";
    if (joins) {
      i = skipSpace(code, i + joins.length);
      wantsMore = true;
      continue;
    }
    if (code[i] === "[") i = (pairs.get(i) ?? code.length) + 1;
    else if (code[i] === "<") i = endOfAngles(code, i, pairs) ?? code.length;
    else if (!wantsMore) return i;
    else if (code[i] === "{" || code[i] === "(") i = (pairs.get(i) ?? code.length) + 1;
    else {
      const name = code.slice(i, i + 200).match(/^(?:"[^"]*"|-?[\w$]+)/)?.[0];
      if (!name) return i;
      i += name.length;
    }
    wantsMore = false;
    i = skipSpace(code, i);
  }
  return i;
}

function endOfExpression(code, start, pairs) {
  for (let i = start; i < code.length; i++) {
    const closesAType = code[i] === ">" && /^\s+=(?!=)/.test(code.slice(i + 1, i + 12));
    if ("([{".includes(code[i])) i = pairs.get(i) ?? code.length;
    else if (code[i] === '"') i = code.indexOf('"', i + 1) === -1 ? code.length : code.indexOf('"', i + 1);
    else if (closesAType || ",;)]}".includes(code[i])) return lastBefore(code, i) + 1;
    else if (code[i] === "\n") {
      const next = skipSpace(code, i);
      const goesOn = CONTINUES_A_LINE.test(code.slice(next, next + 1)) || ENDS_OPEN.test(code.slice(Math.max(start, i - 80), i).trimEnd());
      if (!goesOn) return lastBefore(code, i) + 1;
    }
  }
  return code.length;
}

function startOfName(code, open, pairs) {
  const end = lastBefore(code, open) + 1;
  if (code[end - 1] === ">") {
    let depth = 0;
    for (let i = end - 1; i >= 0 && !";{([".includes(code[i]); i--) {
      if (")]}".includes(code[i])) i = pairs.get(i) ?? -1;
      if (code[i] === ">" && code[i - 1] !== "=") depth++;
      if (code[i] === "<" && --depth === 0) return startOfName(code, i, pairs);
    }
  }
  const name = code.slice(Math.max(0, end - 200), end).match(/(?:[\w$#]+|"[^"]*"|\]|\bfunction\s*\*)$/)?.[0];
  return name ? end - name.length : open;
}

function functionAt(code, open, pairs) {
  const start = startOfName(code, open, pairs);
  const name = code.slice(start, open).match(/^[\w$#]+/)?.[0];
  const close = pairs.get(open);
  const afterParameters = skipSpace(code, close + 1);
  const next = code[afterParameters] === ":" ? skipSpace(code, endOfType(code, afterParameters + 1, pairs)) : afterParameters;
  if (code.startsWith("=>", next)) return { start: name && name !== "async" ? open : start, arrow: next, type: [afterParameters, next] };
  if (code[next] !== "{" || start === open || CONDITIONS.has(name)) return null;
  const isAwaitedLoop = name === "await" && wordBefore(code, start) === "for";
  if (isAwaitedLoop || /\b(?:extends|implements|new)\s+[\w$.]*$/.test(code.slice(Math.max(0, start - 200), start))) return null;
  const declared = code.slice(Math.max(0, start - 40), start).match(/(?:\basync\s+)?\bfunction\s*\*?\s*$/)?.[0];
  return { start: start - (declared?.length ?? 0), body: next, type: [afterParameters, next] };
}

function functionsIn(code, pairs) {
  const found = [];
  const arrows = new Map();
  const returnTypes = [];
  for (let i = 0; i < code.length; i++) {
    if (code[i] === "(" && pairs.has(i) && !returnTypes.some(([from, to]) => i > from && i < to)) {
      const made = functionAt(code, i, pairs);
      if (made && made.type[1] > made.type[0]) returnTypes.push(made.type);
      if (made?.arrow) arrows.set(made.arrow, made.start);
      else if (made) found.push([made.start, pairs.get(made.body) ?? code.length - 1]);
    }
    if (code[i] !== "=" || code[i + 1] !== ">" || returnTypes.some(([from, to]) => i > from && i < to)) continue;
    const parameter = code.slice(Math.max(0, i - 120), i).match(/(?:\basync\s+)?[\w$]+\s*$/)?.[0];
    const start = arrows.get(i) ?? (parameter && i - parameter.length);
    if (start === undefined) continue;
    const body = skipSpace(code, i + 2);
    found.push([start, code[body] === "{" ? (pairs.get(body) ?? code.length - 1) : endOfExpression(code, body, pairs) - 1]);
  }
  return found.sort(([a], [b]) => a - b);
}

function opensControl(code, at, pairs) {
  const before = code.slice(Math.max(0, at - 120), at).trimEnd();
  if (!before.endsWith(")")) return OPENS_A_BLOCK.has(before.match(/(?:^|[^.\w$])(\w+)$/)?.[1]);
  const open = pairs.get(lastBefore(code, at));
  const word = open !== undefined && wordBefore(code, open);
  return CONDITIONS.has(word) || (word === "await" && /\bfor\s+await\s*$/.test(code.slice(Math.max(0, open - 40), open)));
}

export function shapeOf(text, file) {
  const code = codeOnly(text, file);
  const pairs = bracketPairs(code);
  const lineStarts = [...code.matchAll(/\n/g)].map((m) => m.index);
  const lineAt = (at) => {
    let [low, high] = [0, lineStarts.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (lineStarts[middle] < at) low = middle + 1;
      else high = middle;
    }
    return low + 1;
  };
  const functions = functionsIn(code, pairs).map(([start, end]) => ({ line: lineAt(start), lines: lineAt(end) - lineAt(start) + 1 }));
  let deepest = { depth: 0, line: 1 };
  const controls = [];
  for (let i = 0; i < code.length; i++) {
    while (controls.length && controls.at(-1) < i) controls.pop();
    if (code[i] !== "{" || !opensControl(code, i, pairs)) continue;
    controls.push(pairs.get(i) ?? code.length);
    if (controls.length > deepest.depth) deepest = { depth: controls.length, line: lineAt(i) };
  }
  return { lines: text.split("\n").length - (text.endsWith("\n") ? 1 : 0), functions, deepest };
}
