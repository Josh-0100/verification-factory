const BEFORE_A_VALUE = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "else", "do", "await", "yield", "default", "instanceof"]);
const CONDITION = /\b(?:if|while|for|with)\s*$/;
const TYPE_ONLY = /\.[mc]?ts$/;
const JSX_START = /^<(?:>|[A-Za-z_$][\w$.:-]*(?=[\s/>]))/;
const GENERIC_START = /^<(?:const\s+)?[\w$]+\s*(?:,|extends\b|=[^>"'{]*>\s*\()/;

const blank = (text) => text.replace(/[^\n]/g, " ");
const quoted = (text) => (text.length < 2 ? blank(text) : `"${blank(text.slice(1, -1))}"`);

class Reader {
  constructor(text, file) {
    this.text = text;
    this.canHoldJsx = !TYPE_ONLY.test(file);
    this.at = 0;
    this.code = [];
    this.comments = [];
    this.last = "";
    this.word = "";
    this.openings = [];
    this.closedACondition = false;
  }

  emit(shown, end, last) {
    this.code.push(shown);
    this.at = end;
    if (last === undefined) return;
    this.last = last;
    this.word = "";
  }

  literal(end) {
    this.emit(quoted(this.text.slice(this.at, end)), end, '"');
  }

  startsAValue() {
    if (this.word) return BEFORE_A_VALUE.has(this.word);
    if (this.last === ")") return this.closedACondition;
    return !['"', "]", "}", "postfix"].includes(this.last);
  }

  endOfQuoted(quote, escapes) {
    for (let i = this.at + 1; i < this.text.length; i++) {
      if (escapes && this.text[i] === "\\") i++;
      else if (this.text[i] === quote) return i + 1;
      else if (escapes && this.text[i] === "\n") return i;
    }
    return this.text.length;
  }

  endOfRegex() {
    let inClass = false;
    for (let i = this.at + 1; i < this.text.length && this.text[i] !== "\n"; i++) {
      const c = this.text[i];
      if (c === "\\") i++;
      else if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) return i + 1 + this.text.slice(i + 1).match(/^\w*/)[0].length;
    }
    return null;
  }

  comment(end) {
    this.comments.push([this.at, end]);
    this.emit(blank(this.text.slice(this.at, end)), end);
  }

  template() {
    let start = this.at + 1;
    this.at++;
    this.code.push("(");
    while (this.at < this.text.length && this.text[this.at] !== "`") {
      if (!this.text.startsWith("${", this.at)) {
        this.at += this.text[this.at] === "\\" ? 2 : 1;
        continue;
      }
      this.code.push(blank(this.text.slice(start, this.at)), "(,");
      this.at += 2;
      this.last = ",";
      this.word = "";
      this.readUntil("}");
      if (this.at < this.text.length) this.code.push(")");
      this.at++;
      start = this.at;
    }
    const closing = Math.min(this.at, this.text.length);
    this.code.push(blank(this.text.slice(start, closing)), closing < this.text.length ? ")" : "");
    this.at = Math.min(closing + 1, this.text.length);
    this.last = '"';
    this.word = "";
  }

  tag() {
    this.at++;
    this.code.push(" ");
    while (this.at < this.text.length) {
      const c = this.text[this.at];
      if (this.text.startsWith("/>", this.at)) return this.emit("  ", this.at + 2), false;
      if (c === ">") return this.emit(" ", this.at + 1), true;
      if (c === '"' || c === "'") this.literal(this.endOfQuoted(c, false));
      else if (c === "{") this.braces();
      else if (this.isComment()) this.comment(this.endOfComment());
      else this.emit(c === "\n" ? c : " ", this.at + 1);
    }
    return false;
  }

  braces() {
    this.emit("{", this.at + 1, "{");
    this.readUntil("}");
    this.emit("}", this.at + 1, "}");
  }

  jsx() {
    const start = this.code.length;
    let depth = 0;
    do {
      if (this.text.startsWith("</", this.at)) {
        const end = this.text.indexOf(">", this.at) + 1 || this.text.length;
        this.emit(blank(this.text.slice(this.at, end)), end);
        depth--;
      } else if (this.text[this.at] === "<") depth += this.tag() ? 1 : 0;
      else if (this.text[this.at] === "{") this.braces();
      else this.emit(this.text[this.at] === "\n" ? "\n" : " ", this.at + 1);
    } while (depth > 0 && this.at < this.text.length);
    const element = this.code.splice(start).join("");
    this.code.push(`(${element.slice(1, -1)})`);
    this.last = '"';
    this.word = "";
  }

  isComment() {
    return this.text.startsWith("//", this.at) || this.text.startsWith("/*", this.at);
  }

  endOfComment() {
    const [mark, extra] = this.text[this.at + 1] === "/" ? ["\n", 0] : ["*/", 2];
    const end = this.text.indexOf(mark, this.at + 2);
    return end === -1 ? this.text.length : end + extra;
  }

  isJsx() {
    const rest = this.text.slice(this.at, this.at + 200);
    return this.canHoldJsx && this.startsAValue() && JSX_START.test(rest) && !GENERIC_START.test(rest);
  }

  punctuation(c) {
    if (c === "(") this.openings.push(CONDITION.test(this.code.slice(-12).join("").replace(/\bawait\s*$/, "")));
    if (c === ")") this.closedACondition = this.openings.pop() ?? false;
    const isPostfix = (c === "!" && (this.word || [")", "]"].includes(this.last)) && this.text[this.at + 1] !== "=") || ((c === "+" || c === "-") && this.last === c && this.text[this.at - 1] === c && this.afterAValue);
    if (c === "+" || c === "-") this.afterAValue = this.last !== c ? Boolean(this.word) || [")", "]"].includes(this.last) : this.afterAValue;
    this.emit(c, this.at + 1, isPostfix ? "postfix" : c);
  }

  next() {
    const c = this.text[this.at];
    if (/\s/.test(c)) return this.emit(c, this.at + 1);
    const word = /[\w$#@]/.test(c) && this.text.slice(this.at, this.at + 400).match(/^[\w$#@]+/)[0];
    if (word) {
      const isProperty = this.last === ".";
      this.emit(word, this.at + word.length, "word");
      this.word = isProperty ? "property" : word;
      return;
    }
    if (this.isComment()) return this.comment(this.endOfComment());
    if (c === '"' || c === "'") return this.literal(this.endOfQuoted(c, true));
    if (c === "`") return this.template();
    if (c === "<" && this.isJsx()) return this.jsx();
    const endOfRegex = c === "/" && this.startsAValue() && this.endOfRegex();
    if (endOfRegex) return this.literal(endOfRegex);
    this.punctuation(c);
  }

  readUntil(closing) {
    let depth = 0;
    while (this.at < this.text.length) {
      const c = this.text[this.at];
      if (closing && c === closing && depth === 0) return;
      if (c === "{") depth++;
      if (c === "}") depth--;
      this.next();
    }
  }
}

export function readCode(text, file = "") {
  const reader = new Reader(text, file);
  reader.readUntil(null);
  return { code: reader.code.join(""), comments: reader.comments };
}

export const codeOnly = (text, file) => readCode(text, file).code;

export function withoutComments(text, file) {
  let kept = text;
  for (const [start, end] of readCode(text, file).comments) kept = kept.slice(0, start) + blank(kept.slice(start, end)) + kept.slice(end);
  return kept;
}

const CLOSES = { ")": "(", "]": "[", "}": "{" };

export function bracketPairs(code) {
  const pairs = new Map();
  const open = [];
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === "(" || c === "[" || c === "{") open.push(i);
    else if (CLOSES[c]) {
      const start = open.findLastIndex((at) => code[at] === CLOSES[c]);
      if (start === -1) continue;
      pairs.set(open[start], i);
      pairs.set(i, open[start]);
      open.length = start;
    }
  }
  return pairs;
}
