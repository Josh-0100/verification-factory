const VERB = { open: "opens", save: "saves", reject: "is refused", retry: "reloads" };

export function lostUpdateChart(result, names, { title } = {}) {
  const id = new Map(result.nodes.map((n, i) => [n.key, `s${i}`]));
  const label = (n) => {
    const who = n.pc.map((p, i) => `${names[i]} ${p === "idle" ? "idle" : p === "editing" ? `editing v${n.seen[i]}` : p === "done" ? "saved" : "refused"}`);
    return `v${n.v} · ${who.join(", ")}${n.lost ? " (edit lost)" : ""}`;
  };
  const lines = ["stateDiagram-v2"];
  if (title) lines.unshift("---", `title: ${title}`, "---");
  for (const n of result.nodes) lines.push(`  ${id.get(n.key)}: ${label(n)}`);
  lines.push(`  [*] --> ${id.get(result.initial)}`);
  for (const e of result.graph) lines.push(`  ${id.get(e.from)} --> ${id.get(e.to)}: ${names[e.a.i]} ${VERB[e.a.k]}`);
  for (const n of result.nodes) if (n.pc.every((p) => p === "done")) lines.push(`  ${id.get(n.key)} --> [*]`);
  lines.push("  classDef bug fill:#ff4d6d,color:#fff,stroke:#ff4d6d");
  const bad = result.nodes.filter((n) => n.lost).map((n) => id.get(n.key));
  if (bad.length) lines.push(`  class ${bad.join(",")} bug`);
  return lines.join("\n") + "\n";
}
