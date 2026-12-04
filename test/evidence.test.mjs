import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../src/config.mjs";
import { runPipeline } from "../src/runner.mjs";
import { globToRegExp } from "../src/evidence.mjs";
import { createFactoryServer, listen } from "../src/server.mjs";
import { featureCoverage, parseFeature } from "../src/features.mjs";
import { checkLostUpdate } from "../src/model/lost-update.mjs";
import { lostUpdateChart } from "../src/model/mermaid.mjs";
import { pageCheck } from "../src/checks/page.mjs";
import { project } from "./helpers.mjs";

const writeEvidence = (name, text) => ({ name, run: `node -e "require('fs').writeFileSync(require('path').join(process.env.FACTORY_EVIDENCE_DIR,'${name}'),'${text}')"` });

test("globs match the way people expect", () => {
  assert.equal(globToRegExp("test-results/**/*.webm").test("test-results/a/b/video.webm"), true);
  assert.equal(globToRegExp("test-results/**/*.webm").test("test-results/video.webm"), true);
  assert.equal(globToRegExp("shots/*.png").test("shots/a/b.png"), false);
  assert.equal(globToRegExp("a?.png").test("ab.png"), true);
});

test("each check gets its own evidence folder, and matching files are collected", async () => {
  const root = await project({
    stages: [
      {
        id: "runtime",
        layer: "verification",
        checks: [
          writeEvidence("proof.png", "png"),
          { name: "e2e", run: "node -e \"require('fs').mkdirSync('out/v',{recursive:true});require('fs').writeFileSync('out/v/run.webm','v')\"", evidence: ["out/**/*.webm"] },
        ],
      },
    ],
  });
  const run = await runPipeline(root, await loadConfig(root));
  const [a, b] = run.stations[0].checks;
  assert.deepEqual(a.evidence.map((e) => [e.name, e.kind]), [["proof.png", "image"]]);
  assert.deepEqual(b.evidence.map((e) => [e.name, e.kind]), [["run.webm", "video"]]);
  assert.match(a.evidence[0].path, /^evidence\/runtime\/1-proof-png\/proof\.png$/);
});

test("evidence is served with a sandbox policy, and nothing outside a run's evidence folder is", async () => {
  const root = await project({ stages: [{ id: "s", checks: [writeEvidence("note.txt", "hello")] }] });
  const run = await runPipeline(root, await loadConfig(root));
  const server = createFactoryServer(root);
  const port = await listen(server, 0, 0);
  try {
    const p = run.stations[0].checks[0].evidence[0].path;
    const ok = await fetch(`http://localhost:${port}/evidence/${run.id}/${p}`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), "hello");
    assert.match(ok.headers.get("content-security-policy"), /sandbox/);
    const sanity = await fetch(`http://localhost:${port}/evidence/${run.id}/evidence/..%2f..%2f..%2f..%2ffactory.config.json`);
    assert.equal(sanity.status, 404, "the path guard let a read escape the evidence folder");
    for (const bad of [`/evidence/${run.id}/evidence/..%2f..%2f..%2f..%2f..%2ffactory.config.json`, `/evidence/${run.id}/evidence/s/x.html`]) {
      assert.equal((await fetch(`http://localhost:${port}${bad}`)).status, 404, bad);
    }
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test("feature files are parsed by their four sections", () => {
  const f = parseFeature("search", "# Search notes\n\nFind a note by text.\n\n## Sub-features\n\n- filters\n\n## How to get to it (user POV)\n\nPress Cmd+K.\n\n## Driving it with playwright\n\nType in the box.\n\n## Gotchas\n\nNeeds seed data.\n");
  assert.deepEqual([f.title, f.summary, f.reach, f.drive, f.gotchas], ["Search notes", "Find a note by text.", "Press Cmd+K.", "Type in the box.", "Needs seed data."]);
});

test("the feature map shows the latest proof of each feature, and features nothing proves", async () => {
  const root = await project({
    features: "features",
    stages: [{ id: "runtime", layer: "verification", checks: [{ name: "drive search", run: "node -e \"process.exit(0)\"", features: ["search"] }, { name: "drive ghost", run: "node -e \"process.exit(0)\"", features: ["ghost"] }] }],
  });
  await mkdir(join(root, "features"));
  await writeFile(join(root, "features", "search.md"), "# Search\n");
  await writeFile(join(root, "features", "export.md"), "# Export\n");
  await writeFile(join(root, "features", "README.md"), "# Map\n");
  const config = await loadConfig(root);
  await runPipeline(root, config);
  const cov = await featureCoverage(root, config);
  const by = Object.fromEntries(cov.features.map((f) => [f.id, f]));
  assert.equal(by.search.last.ok, true);
  assert.equal(by.search.last.check, "drive search");
  assert.equal(by.export.last, null);
  assert.equal(by.export.covered, false);
  assert.deepEqual(cov.unknown, ["ghost"]);
  assert.equal(cov.features.length, 2);
});

test("a feature's status comes from its most recent run, not an older one", async () => {
  const root = await project({ features: "features", stages: [{ id: "runtime", layer: "verification", checks: [{ name: "drive", run: "node -e \"process.exit(require('fs').existsSync('fixed')?0:1)\"", features: ["search"] }] }] });
  await mkdir(join(root, "features"));
  await writeFile(join(root, "features", "search.md"), "# Search\n");
  const config = await loadConfig(root);
  assert.equal((await runPipeline(root, config)).ok, false);
  await new Promise((r) => setTimeout(r, 1100));
  await writeFile(join(root, "fixed"), "");
  assert.equal((await runPipeline(root, config)).ok, true);
  const [f] = (await featureCoverage(root, config)).features;
  assert.equal(f.last.ok, true);
});

test("the statechart draws every state and marks the lost edit", () => {
  const r = checkLostUpdate(2, false);
  const chart = lostUpdateChart(r, ["Amira", "Ben"]);
  assert.match(chart, /^stateDiagram-v2/);
  assert.equal((chart.match(/^ {2}s\d+: /gm) ?? []).length, 13);
  assert.match(chart, /Ben saves/);
  assert.match(chart, /class s\d+ bug/);
  assert.doesNotMatch(lostUpdateChart(checkLostUpdate(2, true), ["Amira", "Ben"]), /class s\d+ bug/);
});

test("the page check passes on the right page and fails on the wrong status or text", async () => {
  const server = createServer((req, res) => {
    res.writeHead(req.url === "/missing" ? 404 : 200, { "content-type": "text/html" });
    res.end("<h1>Employers</h1>");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await pageCheck(base + "/", { expect: "Employers" })).ok, true);
    const missing = await pageCheck(base + "/missing");
    assert.equal(missing.ok, false);
    assert.match(missing.output, /answered 404/);
    assert.equal((await pageCheck(base + "/", { expect: "Students" })).ok, false);
    assert.match((await pageCheck("http://127.0.0.1:9/")).output, /Is the app running/);
  } finally {
    server.close();
  }
});
