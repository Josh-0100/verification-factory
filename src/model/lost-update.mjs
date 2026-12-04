export function checkLostUpdate(staffCount, versionCheck) {
  const key = (s) => `${s.v}|${s.pc.join()}|${s.seen.join()}|${s.lost ? 1 : 0}`;
  const init = {
    v: 0,
    pc: Array(staffCount).fill("idle"),
    seen: Array(staffCount).fill(0),
    lost: false,
  };

  const next = (s) => {
    const out = [];
    for (let i = 0; i < staffCount; i++) {
      if (s.pc[i] === "idle") {
        const pc = s.pc.slice();
        const seen = s.seen.slice();
        pc[i] = "editing";
        seen[i] = s.v;
        out.push({ a: { k: "open", i, v: s.v }, t: { ...s, pc, seen } });
      }
      if (s.pc[i] === "editing") {
        const pc = s.pc.slice();
        const stale = s.seen[i] !== s.v;
        if (versionCheck && stale) {
          pc[i] = "rejected";
          out.push({ a: { k: "reject", i, saw: s.seen[i], v: s.v }, t: { ...s, pc } });
        } else {
          pc[i] = "done";
          out.push({
            a: { k: "save", i, saw: s.seen[i], v: s.v },
            t: { ...s, pc, v: s.v + 1, lost: s.lost || stale },
          });
        }
      }
      if (s.pc[i] === "rejected") {
        const pc = s.pc.slice();
        pc[i] = "idle";
        out.push({ a: { k: "retry", i }, t: { ...s, pc } });
      }
    }
    return out;
  };

  const parent = new Map([[key(init), null]]);
  const states = new Map([[key(init), init]]);
  const graph = [];
  const queue = [init];
  let bug = null;
  let edges = 0;
  while (queue.length) {
    const s = queue.shift();
    if (s.lost && !bug) bug = s;
    for (const { a, t } of next(s)) {
      edges++;
      const k = key(t);
      graph.push({ from: key(s), to: k, a });
      states.set(k, t);
      if (!parent.has(k)) {
        parent.set(k, { from: s, a });
        queue.push(t);
      }
    }
  }

  const path = [];
  if (bug) {
    let k = key(bug);
    while (parent.get(k)) {
      const p = parent.get(k);
      path.unshift(p.a);
      k = key(p.from);
    }
  }
  return { states: parent.size, edges, holds: !bug, path, initial: key(init), nodes: [...states].map(([k, s]) => ({ key: k, ...s })), graph };
}
