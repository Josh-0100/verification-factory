const COLOUR = /\x1b\[[0-9;]*m/g;
const PASSED = /^\s*(ok(\s|$)|[✔✓]\s)/;
const EXPECTED = /^\s*not ok\b.*# (TODO|SKIP)\b/i;
const WARNING = /\bwarning\b/i;
const NAMES_A_FAILURE = /^\s*(not ok\b|[✖✗✕×●]\s|(--- )?FAIL(ED)?\b|RULE \S+:|\d+:\d+\s+error\b)|\berror (TS\d+:|[\w-]+\([\w/-]+\):)/;
const MENTIONS_AN_ERROR = /(^|\s)(\w*Error|error|fatal|panic)(\[\w+\])?:\s/;
const DETAIL_LINES = 12;
const LONGEST_LINE = 400;
const MOST_BLOCKS = 500;
const ENDING_AFTER_A_CAUSE = 1500;

const shorten = (text, longest = LONGEST_LINE) => (text.length > longest ? `${text.slice(0, longest)}…` : text);
const endOf = (text, room) => (room > 0 ? text.slice(-room) : "");

export function failureBlocks(output) {
  const lines = output.replace(COLOUR, "").split("\n");
  const matching = (test) => lines.flatMap((line, i) => (!PASSED.test(line) && !EXPECTED.test(line) && test(line) ? [i] : []));
  const named = matching((line) => NAMES_A_FAILURE.test(line));
  const starts = named.length ? named : matching((line) => MENTIONS_AN_ERROR.test(line) && !WARNING.test(line));
  return starts.slice(0, MOST_BLOCKS).map((start, n) => {
    const block = [lines[start]];
    const end = Math.min(starts[n + 1] ?? lines.length, start + 1 + DETAIL_LINES);
    for (let i = start + 1; i < end && !PASSED.test(lines[i]) && !WARNING.test(lines[i]); i++) block.push(lines[i]);
    return block.map((line) => shorten(line)).join("\n").trimEnd();
  });
}

export function listThatFits(items, room, separator = "\n") {
  const more = (left) => `${separator}…and ${left} more`;
  let text = "";
  for (const [i, item] of items.entries()) {
    const next = text ? text + separator + item : item;
    const left = items.length - i - 1;
    if (next.length + (left ? more(left).length : 0) > room) return text ? text + more(items.length - i) : shorten(item, Math.max(0, room - more(left).length - 1)) + (left ? more(left) : "");
    text = next;
  }
  return text;
}

function causes(blocks, room) {
  const everything = blocks.join("\n");
  if (everything.length <= room) return everything;
  const names = listThatFits(blocks.map((b) => b.split("\n")[0]), Math.floor(room / 2));
  return `${names}\nDetails:\n${listThatFits(blocks, room - names.length - 10)}`;
}

export function describeFailure(check, limit) {
  const { name, run, code, timedOut, output, complete, failures, log } = check;
  const heading = [`Check "${shorten(name, 100)}" ${timedOut ? "timed out" : `exited with code ${code}`}. Rerun it with: ${shorten(run)}`, ...(log ? [`Saved output: ${log}`] : [])].join("\n");
  const room = limit - heading.length - 40;
  if (complete && output.length <= room) return `${heading}\nOutput:\n${output}`;
  if (!failures?.length) return `${heading}\nLast output:\n${endOf(output, room)}`;
  const why = causes(failures, Math.max(0, Math.floor(room * 0.8)));
  return `${heading}\nWhat failed:\n${why}\nLast output:\n${endOf(output, Math.min(ENDING_AFTER_A_CAUSE, room - why.length))}`;
}
