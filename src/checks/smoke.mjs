import { request } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createFactoryServer, listen } from "../server.mjs";
import { screenshot } from "../evidence.mjs";

function statusWithHost(port, path, host) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
}

export async function smokeCheck(root, evidenceDir) {
  const server = createFactoryServer(root);
  const port = await listen(server, 0, 0);
  const base = `http://localhost:${port}`;
  const results = [];
  const expect = async (name, fn) => {
    try {
      const detail = await fn();
      results.push({ name, ok: true, detail });
    } catch (e) {
      results.push({ name, ok: false, detail: e.message });
    }
  };
  try {
    await expect("dashboard page loads", async () => {
      const r = await fetch(base + "/");
      const t = await r.text();
      if (r.status !== 200 || !t.includes("<svg")) throw new Error(`status ${r.status}, page without chart`);
      return `200, ${t.length} bytes`;
    });
    await expect("state API lists the stations", async () => {
      const r = await fetch(base + "/api/state");
      const j = await r.json();
      if (r.status !== 200) throw new Error(`status ${r.status}`);
      if (j.configError) throw new Error(j.configError);
      const n = j.config.stages.flat().length;
      if (!n) throw new Error("no stations");
      if (evidenceDir) await writeFile(join(evidenceDir, "api-state.json"), JSON.stringify({ config: j.config, runs: j.runs.length, features: j.features?.features?.length ?? 0 }, null, 2));
      return `${n} stations`;
    });
    await expect("a run can't be started from another site", async () => {
      const r = await fetch(base + "/api/run", { method: "POST", headers: { origin: "https://evil.example", "x-factory": "1" } });
      if (r.status !== 403) throw new Error(`expected 403, got ${r.status}`);
      return "403";
    });
    await expect("a run can't be started without the dashboard header", async () => {
      const r = await fetch(base + "/api/run", { method: "POST" });
      if (r.status !== 403) throw new Error(`expected 403, got ${r.status}`);
      return "403";
    });
    await expect("evidence can't be read from outside a run's evidence folder", async () => {
      for (const p of ["/evidence/x/evidence/..%2f..%2f..%2f..%2ffactory.config.json", "/evidence/x/evidence/a.html", "/evidence/..%2f..%2f/evidence/a.png"]) {
        const r = await fetch(base + p);
        if (r.status !== 404) throw new Error(`${p} answered ${r.status}`);
      }
      return "404";
    });
    await expect("requests for other host names are refused", async () => {
      const status = await statusWithHost(port, "/api/state", "attacker.example");
      if (status !== 403) throw new Error(`expected 403, got ${status}`);
      return "403";
    });
    if (evidenceDir) {
      const shot = await screenshot(`http://127.0.0.1:${port}/#still`, join(evidenceDir, "dashboard.png"), { waitMs: 3000 });
      results.push({ name: "dashboard screenshot", ok: true, detail: shot.ok ? "saved dashboard.png" : `skipped: ${shot.reason}` });
    }
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
  return {
    ok: results.every((r) => r.ok),
    output: results.map((r) => `${r.ok ? "pass" : "FAIL"}  ${r.name}: ${r.detail}`).join("\n"),
  };
}
