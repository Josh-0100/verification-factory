import { spawn, spawnSync } from "node:child_process";
import { copyFile, mkdir, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import { DIR } from "./store.mjs";

const KINDS = {
  image: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"],
  video: [".mp4", ".webm", ".mov"],
  chart: [".mmd"],
  text: [".txt", ".log", ".json", ".md", ".csv", ".tla", ".cfg"],
};

export const TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mmd": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".json": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".csv": "text/plain; charset=utf-8",
  ".tla": "text/plain; charset=utf-8",
  ".cfg": "text/plain; charset=utf-8",
};

export function kindOf(name) {
  const ext = extname(name).toLowerCase();
  return Object.keys(KINDS).find((k) => KINDS[k].includes(ext)) ?? "file";
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "check";

export function runEvidenceRoot(root, runId) {
  return join(root, DIR, "runs", runId);
}

export async function makeCheckDir(root, runId, stationId, index, name) {
  const rel = join("evidence", stationId, `${index + 1}-${slug(name)}`);
  const dir = join(runEvidenceRoot(root, runId), rel);
  await mkdir(dir, { recursive: true });
  return dir;
}

export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

async function walk(root, rel, out) {
  let entries;
  try {
    entries = await readdir(join(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === ".git" || e.name === DIR) continue;
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await walk(root, p, out);
    else out.push(p);
  }
}

export async function collectGlobs(root, globs, since, dest) {
  if (!globs?.length) return;
  const files = [];
  await walk(root, "", files);
  await mkdir(dest, { recursive: true });
  const res = globs.map(globToRegExp);
  for (const f of files) {
    if (!res.some((r) => r.test(f))) continue;
    const s = await stat(join(root, f)).catch(() => null);
    if (s && s.mtimeMs >= since - 1000) await copyFile(join(root, f), join(dest, basename(f)));
  }
}

export async function listEvidence(root, runId, dir) {
  const out = [];
  const base = runEvidenceRoot(root, runId);
  const files = [];
  await walk(dir, "", files);
  for (const f of files.sort()) {
    const s = await stat(join(dir, f)).catch((e) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
    if (s) out.push({ name: f, path: relative(base, join(dir, f)).split("\\").join("/"), size: s.size, kind: kindOf(f) });
  }
  return out;
}

export function findChrome() {
  const env = process.env.CHROME_PATH;
  if (env && existsSync(env)) return env;
  const mac = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ];
  for (const p of mac) if (existsSync(p)) return p;
  for (const name of ["google-chrome", "chromium", "chromium-browser"]) {
    const r = spawnSync("which", [name], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

export function screenshot(url, file, { width = 1280, height = 860, waitMs = 2500 } = {}) {
  const chrome = findChrome();
  if (!chrome) return Promise.resolve({ ok: false, reason: "No Chrome, Chromium, Brave or Edge found. Set CHROME_PATH to take screenshots." });
  const args = ["--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check", `--window-size=${width},${height}`, `--virtual-time-budget=${waitMs}`, `--screenshot=${file}`, url];
  return new Promise((resolve) => {
    const child = spawn(chrome, args, { stdio: "ignore" });
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill("SIGKILL");
    }, 20000);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, reason: e.message });
    });
    child.on("close", async () => {
      clearTimeout(timer);
      const s = await stat(file).catch(() => null);
      resolve(s?.size ? { ok: true } : { ok: false, reason: killed ? "Chrome gave up after 20s. Pages that hold a live connection open (server-sent events, WebSockets, polling) never finish loading in headless Chrome. Offer a still view without them." : "Chrome ran but saved no screenshot." });
    });
  });
}

export function renderedHtml(url, { waitMs = 2500 } = {}) {
  const chrome = findChrome();
  if (!chrome) return Promise.resolve(null);
  const args = ["--headless=new", "--disable-gpu", "--no-sandbox", "--no-first-run", "--no-default-browser-check", `--virtual-time-budget=${waitMs}`, "--dump-dom", url];
  return new Promise((resolve) => {
    let out = "";
    const child = spawn(chrome, args, { stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
    child.stdout.on("data", (d) => (out += d));
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", () => {
      clearTimeout(timer);
      resolve(out || null);
    });
  });
}
