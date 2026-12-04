import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.mjs";
import { listRuns, readRun, readEventsFrom, eventsSize, readState, readMetrics, appendEvent } from "./store.mjs";
import { runPipeline, BusyError } from "./runner.mjs";
import { TYPES, runEvidenceRoot } from "./evidence.mjs";
import { featureCoverage } from "./features.mjs";
import { hookInstalled } from "./hook.mjs";

const UI = fileURLToPath(new URL("../ui/index.html", import.meta.url));

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return (u.hostname === "localhost" || u.hostname === "127.0.0.1") && u.host === req.headers.host;
  } catch {
    return false;
  }
}

export function createFactoryServer(root) {
  let running = null;
  return createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const host = (req.headers.host ?? "").split(":")[0];
    if (host !== "localhost" && host !== "127.0.0.1") return send(res, 403, { error: "Use http://localhost." });
    try {
      if (req.method === "GET" && url.pathname === "/") return send(res, 200, await readFile(UI, "utf8"), "text/html; charset=utf-8");
      if (req.method === "GET" && url.pathname === "/api/state") {
        let config = null;
        let configError = null;
        try {
          config = await loadConfig(root);
        } catch (e) {
          configError = e.message;
        }
        const runs = await listRuns(root, 25);
        const latest = runs[0] ? await readRun(root, runs[0].id) : null;
        return send(res, 200, { root, config, configError, runs, latest, running: !!running, hookInstalled: await hookInstalled(root), state: await readState(root), metrics: await readMetrics(root), features: config ? await featureCoverage(root, config) : null, offset: await eventsSize(root) });
      }
      const ev = url.pathname.match(/^\/evidence\/([0-9a-z-]+)\/(evidence\/.+)$/);
      if (req.method === "GET" && ev) {
        const base = join(runEvidenceRoot(root, ev[1]), "evidence");
        const file = normalize(join(runEvidenceRoot(root, ev[1]), decodeURIComponent(ev[2])));
        const type = TYPES[extname(file).toLowerCase()];
        if (!file.startsWith(base + "/") || !type) return send(res, 404, { error: "No such evidence." });
        const s = await stat(file).catch(() => null);
        if (!s?.isFile()) return send(res, 404, { error: "No such evidence." });
        res.writeHead(200, {
          "content-type": type,
          "content-length": s.size,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'",
        });
        res.end(await readFile(file));
        return;
      }
      const m = url.pathname.match(/^\/api\/runs\/([0-9a-z-]+)$/);
      if (req.method === "GET" && m) {
        const run = await readRun(root, m[1]);
        return run ? send(res, 200, run) : send(res, 404, { error: "No such run." });
      }
      if (req.method === "POST" && url.pathname === "/api/run") {
        if (!sameOrigin(req) || req.headers["x-factory"] !== "1") return send(res, 403, { error: "Runs start only from the dashboard." });
        if (running) return send(res, 409, { error: "A run is already in progress." });
        const config = await loadConfig(root);
        running = runPipeline(root, config, { trigger: "dashboard" })
          .catch((e) => (e instanceof BusyError ? null : appendEvent(root, { type: "run:error", message: e.message })))
          .finally(() => (running = null));
        return send(res, 202, { started: true });
      }
      if (req.method === "GET" && url.pathname === "/events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        let offset = Number(url.searchParams.get("from") ?? (await eventsSize(root)));
        let busy = false;
        const tick = async () => {
          if (busy) return;
          busy = true;
          try {
            const r = await readEventsFrom(root, offset);
            offset = r.offset;
            for (const ev of r.events) res.write(`data: ${JSON.stringify(ev)}\n\n`);
          } finally {
            busy = false;
          }
        };
        const poll = setInterval(tick, 300);
        const beat = setInterval(() => res.write(": beat\n\n"), 15000);
        req.on("close", () => {
          clearInterval(poll);
          clearInterval(beat);
        });
        return;
      }
      send(res, 404, { error: "Not found." });
    } catch (e) {
      send(res, 500, { error: e.message });
    }
  });
}

export function listen(server, port, tries = 10) {
  return new Promise((resolve, reject) => {
    const attempt = (p, left) => {
      server.once("error", (e) => {
        if (e.code === "EADDRINUSE" && left > 0 && p !== 0) attempt(p + 1, left - 1);
        else reject(e);
      });
      server.listen(p, "127.0.0.1", () => resolve(server.address().port));
    };
    attempt(port, tries);
  });
}
