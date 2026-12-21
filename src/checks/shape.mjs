const CONTROL = new Set(["if", "for", "while", "switch", "catch", "with"]);
const OPENS_A_BLOCK = new Set(["else", "try", "do", "finally", "catch"]);
const BEFORE_A_REGEX = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "else", "do", "await", "yield"]);

const blank = (text) => text.replace(/[^\n]/g, " ");

function endOfQuoted(text, start, quote) {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === quote) return i + 1;
    else if (text[i] === "\n") return i;
  }
  return text.length;
}

const isApostrophe = (text, i) => /[a-z]/i.test(text[i - 1] ?? "") && /[a-z]/i.test(text[i + 1] ?? "") && !/\b(?:return|case|typeof|in|of|from|import)$/.test(text.slice(Math.max(0, i - 10), i));

function endOfRegex(text, start) {
  let inClass = false;
  for (let i = start + 1; i < text.length && text[i] !== "\n"; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "[") inClass = true;
    else if (text[i] === "]") inClass = false;
    else if (text[i] === "/" && !inClass) return i + 1;
  }
  return start + 1;
}

function endOfTemplatePart(text, start) {
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "`") return { end: i + 1, opensCode: false };
    else if (text[i] === "$" && text[i + 1] === "{") return { end: i + 2, opensCode: true };
  }
  return { end: text.length, opensCode: false };
}

function startsRegex(codeSoFar) {
  const before = codeSoFar.trimEnd();
  const word = before.match(/[\w$]+$/)?.[0];
  if (word) return BEFORE_A_REGEX.has(word);
  return !/[)\]}<"'`]$/.test(before);
}

export function codeOnly(text) {
  let code = "";
  const templates = [];
  let i = 0;
  const skipTo = (end) => {
    code += blank(text.slice(i, end));
    i = end;
  };
  const readTemplate = (from) => {
    const { end, opensCode } = endOfTemplatePart(text, from);
    if (opensCode) templates.push(0);
    skipTo(end);
  };
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "/" && next === "/") skipTo((text.indexOf("\n", i) + 1 || text.length + 1) - 1);
    else if (c === "/" && next === "*") skipTo((text.indexOf("*/", i + 2) + 1 || text.length) + 1);
    else if (c === '"' || (c === "'" && !isApostrophe(text, i))) skipTo(endOfQuoted(text, i, c));
    else if (c === "`") readTemplate(i + 1);
    else if (c === "/" && startsRegex(code.slice(-80))) skipTo(endOfRegex(text, i));
    else if (c === "}" && templates.at(-1) === 0) {
      templates.pop();
      readTemplate(i + 1);
    } else {
      if (templates.length && c === "{") templates[templates.length - 1]++;
      if (templates.length && c === "}") templates[templates.length - 1]--;
      code += c;
      i++;
    }
  }
  return code;
}

function kindOfBlock(code, i, lastParens) {
  const from = lastParens ? lastParens.end : Math.max(0, i - 80);
  const head = code.slice(Math.min(from, Math.max(0, i - 80)), i).trimEnd();
  if (head.endsWith("=>")) return "function";
  const word = head.match(/[\w$]+$/)?.[0];
  if (OPENS_A_BLOCK.has(word)) return "control";
  if (!lastParens) return "other";
  const between = code.slice(lastParens.end, i).trimEnd();
  if (between !== "" && !/^\s*:[^;=]*$/.test(between)) return "other";
  if (CONTROL.has(lastParens.word)) return between === "" ? "control" : "other";
  return "function";
}

export function shapeOf(text) {
  const code = codeOnly(text);
  const functions = [];
  let deepest = { depth: 0, line: 1 };
  let depth = 0;
  let line = 1;
  const parens = [];
  const blocks = [];
  let lastParens = null;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === "\n") line++;
    else if (c === "(") {
      const head = code.slice(Math.max(0, i - 80), i).trimEnd().replace(/\bfor\s+await$/, "for");
      parens.push({ word: head.match(/[\w$]+$/)?.[0], line });
    } else if (c === ")") {
      const opened = parens.pop();
      if (opened) lastParens = { ...opened, end: i + 1 };
    } else if (c === "{") {
      const kind = kindOfBlock(code, i, lastParens);
      if (kind === "control") depth++;
      if (depth > deepest.depth) deepest = { depth, line };
      blocks.push({ kind, line: kind === "function" && lastParens ? lastParens.line : line, name: lastParens?.word });
      lastParens = null;
    } else if (c === "}") {
      const closed = blocks.pop();
      if (closed?.kind === "control") depth--;
      if (closed?.kind === "function") functions.push({ line: closed.line, lines: line - closed.line + 1 });
    }
  }
  return { lines: text.split("\n").length - (text.endsWith("\n") ? 1 : 0), functions, deepest };
}
