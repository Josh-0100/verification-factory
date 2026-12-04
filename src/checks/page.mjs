import { join } from "node:path";
import { screenshot, renderedHtml } from "../evidence.mjs";

export async function pageCheck(url, { expect, status, evidenceDir, timeoutMs = 20000 } = {}) {
  const lines = [];
  let ok = true;
  let res;
  let body = "";
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
    body = await res.text();
  } catch (e) {
    return { ok: false, output: `Couldn't load ${url}: ${e.cause?.code ?? e.message}. Is the app running?` };
  }
  const want = status ? Number(status) : null;
  const statusOk = want ? res.status === want : res.ok;
  lines.push(`${statusOk ? "pass" : "FAIL"}  ${url} answered ${res.status}${want ? ` (expected ${want})` : ""}`);
  ok &&= statusOk;
  if (expect) {
    const rendered = await renderedHtml(url);
    const found = (rendered ?? body).includes(expect);
    const where = rendered ? "rendered page" : "page HTML (no Chrome to render JavaScript)";
    lines.push(`${found ? "pass" : "FAIL"}  ${where} ${found ? "contains" : "doesn't contain"} "${expect}"`);
    ok &&= found;
  }
  if (evidenceDir) {
    const name = `page-${new URL(url).pathname.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "home"}.png`;
    const shot = await screenshot(url, join(evidenceDir, name));
    lines.push(shot.ok ? `saved  screenshot ${name}` : `note  no screenshot: ${shot.reason}`);
  }
  return { ok, output: lines.join("\n") };
}
