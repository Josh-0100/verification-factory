const COLOUR = /\x1b\[[0-9;]*m/g;
const PASSED = /^\s*(ok(\s|$)|[✔✓]\s)/;
const EXPECTED = /^\s*not ok\b.*(?<!\\)# (TODO|SKIP)\b/i;
const LINT_WARNING = /^\s*(\S*\d[:)]:?\s+|\S*:\d+\s+)warning\b|^\s*warning[:[]/i;
const NAMES_A_FAILURE = /^\s*(not ok\b|[✖✗✕×]\s(?!\d+ problems?\b)|●\s(?!\s*Console$)|(--- )?FAIL(ED)?\b|ERROR: |RULE \S+:|\d+:\d+\s+error\b)|\berror (TS\d+:|[\w-]+\([\w/-]+\):)/;
const MENTIONS_AN_ERROR = /(^|\s)(\w*Error|error|fatal|panic)( ?\[\w+\])?:\s/;
const DETAIL_LINES = 12;
const LONGEST_LINE = 400;
const MOST_BLOCKS = 500;
const USUAL_ENDING = 2500;
const LEAST_ROOM_FOR_CAUSES = 600;

const shorten = (text, longest = LONGEST_LINE) => (text.length > longest ? `${text.slice(0, longest)}…` : text);
const endOf = (text, room) => (room > 0 ? text.slice(-room) : "");
const indentOf = (line) => line.search(/\S/);

function headingsAbove(lines) {
  const open = [];
  return lines.map((line, i) => {
    const indent = indentOf(line);
    if (indent < 0) return null;
    while (open.length && indentOf(lines[open.at(-1)]) >= indent) open.pop();
    const above = open.at(-1) ?? null;
    open.push(i);
    return above;
  });
}

function endOfDetails(lines, start, isStart) {
  const last = Math.min(lines.length, start + 1 + DETAIL_LINES);
  let i = start + 1;
  while (i < last && !isStart(i) && !PASSED.test(lines[i]) && !LINT_WARNING.test(lines[i]) && (indentOf(lines[i]) < 0 || indentOf(lines[i]) >= indentOf(lines[start]))) i++;
  return i;
}

export function findFailures(output) {
  const lines = output.replace(COLOUR, "").split("\n");
  const headings = headingsAbove(lines);
  const matching = (test) => lines.flatMap((line, i) => (!PASSED.test(line) && !EXPECTED.test(line) && test(line) ? [i] : []));
  const named = new Set(matching((line) => NAMES_A_FAILURE.test(line)));
  const explained = new Set();
  const blockAt = (isStart) => (start) => {
    const end = endOfDetails(lines, start, isStart);
    for (let i = start; i < end; i++) explained.add(i);
    const heading = headings[start];
    return {
      where: heading === null || named.has(heading) ? null : shorten(lines[heading]),
      lines: lines.slice(start, end).join("\n").trimEnd().split("\n").map((line) => shorten(line)),
    };
  };
  const fromNames = [...named].map(blockAt((i) => named.has(i)));
  const mentioned = new Set(matching((line) => MENTIONS_AN_ERROR.test(line) && !LINT_WARNING.test(line)).filter((i) => !explained.has(i)));
  const blocks = fromNames.concat([...mentioned].map(blockAt((i) => named.has(i) || mentioned.has(i))));
  return { blocks: blocks.slice(0, MOST_BLOCKS), omitted: Math.max(0, blocks.length - MOST_BLOCKS) };
}

export function listThatFits(items, room, separator = "\n", omitted = 0) {
  const more = (left) => (left ? `${separator}…and ${left} more` : "");
  let text = "";
  for (const [i, item] of items.entries()) {
    const next = text ? text + separator + item : item;
    const left = items.length - i - 1 + omitted;
    if (next.length + more(left).length > room) return text ? text + more(left + 1) : shorten(item, Math.max(0, room - more(left).length - 1)) + more(left);
    text = next;
  }
  return text + more(omitted);
}

function underHeadings(blocks, textOf) {
  return blocks.map((block, i) => (block.where && block.where !== blocks[i - 1]?.where ? `${block.where}\n${textOf(block)}` : textOf(block)));
}

function causes({ blocks, omitted }, room) {
  const inFull = underHeadings(blocks, (b) => b.lines.join("\n"));
  const everything = listThatFits(inFull, Infinity, "\n", omitted);
  if (everything.length <= room) return everything;
  if (blocks.every((b) => b.lines.length === 1)) return listThatFits(inFull, room, "\n", omitted);
  const names = listThatFits(underHeadings(blocks, (b) => b.lines[0]), Math.floor(room / 2), "\n", omitted);
  return `${names}\nDetails:\n${listThatFits(inFull, room - names.length - 10, "\n", omitted)}`;
}

export function describeFailure(check, limit) {
  const { name, run, code, timedOut, output, complete, failures, log, evidenceLost } = check;
  const heading = [
    `Check "${shorten(name, 100)}" ${timedOut ? "timed out" : `exited with code ${code}`}. Rerun it with: ${shorten(run)}`,
    ...(log ? [`Saved output: ${log}`] : []),
    ...(evidenceLost ? [`Its other evidence could not be saved: ${shorten(evidenceLost)}`] : []),
  ].join("\n");
  const room = limit - heading.length - 80;
  if (complete && output.length <= room) return `${heading}\nOutput:\n${output}`;
  if (!failures?.blocks.length) return `${heading}\nLast output:\n${endOf(output, room)}`;
  const roomForCauses = Math.max(room - USUAL_ENDING, Math.min(LEAST_ROOM_FOR_CAUSES, Math.floor(room / 2)));
  const why = causes(failures, Math.max(0, roomForCauses));
  return `${heading}\nLines that look like the cause (may be incomplete):\n${why}\nLast output:\n${endOf(output, Math.min(USUAL_ENDING, room - why.length))}`;
}

export function shareRoom(items, room, describe) {
  const shortestFirst = items.map((item, i) => ({ item, i, wanted: describe(item, room).length })).sort((a, b) => a.wanted - b.wanted);
  const texts = [];
  let left = room;
  for (const [done, { item, i }] of shortestFirst.entries()) {
    texts[i] = describe(item, Math.floor(left / (items.length - done)));
    left -= texts[i].length;
  }
  return texts;
}
