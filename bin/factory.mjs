#!/usr/bin/env node
import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { CONFIG_FILE, ConfigError, detectConfig, loadConfig, writeConfig, listSourceFiles, lintSuggestion } from "../src/config.mjs";
import { evidenceLost, runPipeline, BusyError } from "../src/runner.mjs";
import { checkEverywhere, readStdinJson, installHook, notChecked } from "../src/hook.mjs";
import { keepOutOfGit } from "../src/gitignore.mjs";
import { createFactoryServer, listen } from "../src/server.mjs";
import { listRuns, readRun } from "../src/store.mjs";
import { commentsCheck } from "../src/checks/comments.mjs";
import { smokeCheck } from "../src/checks/smoke.mjs";
import { rulesCheck } from "../src/checks/rules.mjs";
import { bloatCheck } from "../src/checks/bloat.mjs";
import { describeFailure } from "../src/failure.mjs";
import { ratchet } from "../src/ratchet.mjs";
import { loadCases, prove } from "../src/prove.mjs";
import { approve } from "../src/approved.mjs";
import { needsApproval, whatWasLoosened } from "../src/loosened.mjs";
import { createInterface } from "node:readline/promises";
import { checkLostUpdate } from "../src/model/lost-update.mjs";
import { lostUpdateChart } from "../src/model/mermaid.mjs";
import { pageCheck } from "../src/checks/page.mjs";
import { writeFile } from "node:fs/promises";

const HELP = `verification-factory: every change proves it works before it lands.

Usage: factory <command> [options]

  init                 Detect lint, types and tests, and write ${CONFIG_FILE}
  run                  Run every station now and print the result
  dashboard            Open the live dashboard (default port 4321, --port N, --no-open)
  hook install         Make Claude Code on this machine run the factory each time it finishes a change
  hook                 What Claude Code calls (reads the Stop hook input on stdin)
  status               Show the latest runs
  ratchet              Lower rule baselines and comment budgets to today's counts (never raises them)
  check loosened       Fail if the checks were loosened without approval
  approve              Show how the checks were loosened, and approve it. For you, not for Claude
  prove                Try known-bad changes on a copy and report which the factory catches
  check rules                      Fail if an architecture rule has more hits than its baseline
  check bloat                      Fail if files, functions, nesting or duplicated code grew past the baseline
  check comments --max N [paths]   Fail if comment lines exceed a budget
  check syntax [paths]             Fail if any .js or .mjs file has a syntax error
  check smoke                      Start the dashboard and check its API and safety rules
  check page <url> [--expect text] [--status N]
                                   Load a page, check its status and text, and save a screenshot
  model [--people N] [--lock] [--expect-bug|--expect-hold]
                       Model-check the lost-update example and print the bug path

Run any command from the project's root folder, or pass --root <path>.`;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
const positional = (from) => {
  const out = [];
  for (let i = from; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      if (["--max", "--port", "--root", "--people", "--expect", "--status", "--chart"].includes(args[i])) i++;
      continue;
    }
    out.push(args[i]);
  }
  return out;
};
const root = resolve(opt("--root", process.cwd()));
const C = process.stdout.isTTY ? { ok: "\x1b[36m", bad: "\x1b[31m", dim: "\x1b[2m", off: "\x1b[0m" } : { ok: "", bad: "", dim: "", off: "" };

function printEvent(ev) {
  if (ev.type === "station:start") process.stdout.write(`→ ${ev.station}\n`);
  if (ev.type === "check:end") process.stdout.write(`  ${ev.ok ? C.ok + "pass" : C.bad + "FAIL"}${C.off} ${ev.check} ${C.dim}${(ev.ms / 1000).toFixed(1)}s${C.off}\n`);
  if (ev.type === "station:skip") process.stdout.write(`${C.dim}  skip ${ev.station}${C.off}\n`);
}

const firstLine = (text) => text.split("\n")[0].slice(0, 200);

function printFailures(run) {
  for (const s of run.stations) for (const c of s.checks.filter((c) => !c.ok)) {
    process.stdout.write(`\n${C.bad}${s.label} › ${c.name}${C.off}\n${describeFailure(c, 4000)}\n`);
  }
}

async function init(root, { replace }) {
  const exists = await stat(join(root, CONFIG_FILE)).then(() => true, () => false);
  if (exists && !replace) {
    console.log(`${CONFIG_FILE} already exists. Use --force to replace it.`);
    return;
  }
  const cfg = await detectConfig(root);
  await writeConfig(root, cfg);
  await keepOutOfGit(root, ".factory/");
  console.log(`Wrote ${CONFIG_FILE} with ${cfg.stages.length} stages:`);
  for (const st of cfg.stages) for (const s of st.parallel ?? [st]) console.log(`  ${s.label}: ${s.checks.map((c) => c.run).join(", ")}`);
  const suggestion = await lintSuggestion(root);
  if (suggestion) console.log(`\n${suggestion}`);
  console.log(`\nNext: "factory run" to try it, then "factory hook install" and "factory dashboard".`);
}

async function main() {
  const [cmd, sub] = args;
  if (!cmd || cmd === "help" || flag("--help")) return console.log(HELP);

  if (cmd === "init") return init(root, { replace: flag("--force") });

  if (cmd === "run") {
    const config = await loadConfig(root);
    const run = await runPipeline(root, config, { trigger: "cli", onEvent: printEvent });
    if (!run.ok) printFailures(run);
    if (evidenceLost(run)) console.log(`\n${evidenceLost(run)}`);
    console.log(`\n${run.ok ? C.ok + "Landed" : C.bad + "Repair dock: " + run.failedStation}${C.off} ${C.dim}in ${(run.ms / 1000).toFixed(1)}s, run ${run.id}${C.off}`);
    const loosened = await whatWasLoosened(root);
    if (loosened?.waiting.length) console.log(`\n${needsApproval(loosened, root)}`);
    process.exitCode = run.ok ? 0 : 1;
    return;
  }

  if (cmd === "hook" && sub === "install") {
    await loadConfig(root);
    const r = await installHook(root);
    if (!r.changed) {
      console.log(`The factory hook is already in ${r.file}.`);
      if (r.worksOnOneMachineOnly) console.log(`It calls the factory by a path from one machine, so it fails for anyone else who clones this project.\nTo fix that, delete that hook from the file and run this again.`);
      return;
    }
    console.log(r.replaced ? `Pointed the Stop hook in ${r.file} at this factory. It used to run: ${r.replaced}` : `Added a Stop hook to ${r.file}.`);
    console.log(`That file is yours alone and git ignores it, because the hook names where the factory lives on this machine.\nAnyone else who clones this project runs "factory hook install" once. ${CONFIG_FILE} is the part you share.\nRestart Claude Code in this project to pick it up.`);
    return;
  }

  if (cmd === "hook") {
    const input = await readStdinJson();
    const projectDir = resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd || root);
    let answer;
    try {
      answer = await checkEverywhere(projectDir, input);
    } catch (e) {
      answer = { systemMessage: notChecked(`The factory hit an error: ${e.message}`) };
    }
    if (Object.keys(answer).length) process.stdout.write(JSON.stringify(answer));
    return;
  }

  if (cmd === "dashboard" || cmd === "ui") {
    await stat(join(root, CONFIG_FILE)).catch(() => {
      throw new ConfigError(`No ${CONFIG_FILE} here. Run "factory init" first.`);
    });
    const server = createFactoryServer(root);
    const port = await listen(server, Number(opt("--port", 4321)));
    const url = `http://localhost:${port}`;
    console.log(`Verification factory dashboard: ${url}\nWatching ${root}\nPress Ctrl+C to stop.`);
    if (!flag("--no-open") && process.platform === "darwin") spawn("open", [url], { stdio: "ignore", detached: true }).unref();
    return;
  }

  if (cmd === "status") {
    const runs = await listRuns(root, 10);
    if (!runs.length) return console.log("No runs yet. Try \"factory run\".");
    for (const r of runs) console.log(`${r.ok ? C.ok + "landed" : C.bad + "failed"}${C.off}  ${new Date(r.startedAt).toLocaleString("en-GB")}  ${r.trigger.padEnd(11)} ${r.failedStation ? "at " + r.failedStation : ""}`);
    const latest = await readRun(root, runs[0].id);
    if (latest && !latest.ok) printFailures(latest);
    return;
  }

  if (cmd === "check" && sub === "comments") {
    const max = Number(opt("--max", "0"));
    const paths = positional(2);
    const r = await commentsCheck(root, paths.length ? paths : ["."], max, process.env.FACTORY_RUN_ID);
    console.log(r.output);
    process.exitCode = r.ok ? 0 : 1;
    return;
  }

  if (cmd === "check" && sub === "syntax") {
    const paths = positional(2);
    const files = await listSourceFiles(root, paths.length ? paths : ["."], [".js", ".mjs", ".cjs"]);
    let bad = 0;
    for (const f of files) {
      const r = await new Promise((res) => {
        const p = spawn(process.execPath, ["--check", join(root, f)], { stdio: ["ignore", "ignore", "pipe"] });
        let err = "";
        p.stderr.on("data", (d) => (err += d));
        p.on("close", (code) => res({ code, err }));
      });
      if (r.code !== 0) {
        bad++;
        console.log(`FAIL ${f}\n${r.err.trim()}`);
      }
    }
    console.log(`${files.length - bad} of ${files.length} files parse.`);
    process.exitCode = bad ? 1 : 0;
    return;
  }

  if (cmd === "check" && sub === "rules") {
    const r = await rulesCheck(root, await loadConfig(root), process.env.FACTORY_RUN_ID);
    console.log(r.output);
    process.exitCode = r.ok ? 0 : 1;
    return;
  }

  if (cmd === "check" && sub === "bloat") {
    const r = await bloatCheck(root, (await loadConfig(root)).bloat);
    console.log(r.output);
    process.exitCode = r.ok ? 0 : 1;
    return;
  }

  if (cmd === "ratchet") {
    const r = await ratchet(root);
    for (const c of r.changes) console.log(`${C.ok}lowered${C.off}  ${c}`);
    for (const h of r.held) console.log(`${C.bad}held${C.off}     ${h}`);
    if (!r.changes.length && !r.held.length) console.log("Every baseline already matches today's count.");
    if (r.changes.length) console.log(`\nUpdated ${CONFIG_FILE}. Commit it so the lower numbers stick.`);
    return;
  }

  if (cmd === "approve" || (cmd === "check" && sub === "loosened")) {
    const loosened = await whatWasLoosened(root);
    if (!loosened) throw new ConfigError("There is nothing to compare with yet. This needs a git repository with a commit.");
    const { waiting, approved, from } = loosened;
    for (const change of approved) console.log(`${C.dim}approved${C.off}  ${change}`);
    if (!waiting.length) return console.log(`${C.ok}Nothing to approve.${C.off} The checks are at least as strict as in ${from}.`);
    console.log(`Compared with ${from}, the checks were loosened:\n`);
    for (const change of waiting) console.log(`${C.bad}loosened${C.off}  ${change}`);
    process.exitCode = 1;
    if (cmd === "check") return;
    if (!process.stdin.isTTY) return console.log("\nNot approved. Only a person can approve this, by running factory approve in their own terminal.");
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await terminal.question('\nType "approve" to accept exactly these changes: ');
    terminal.close();
    if (answer.trim() !== "approve") return console.log("Not approved.");
    await approve(root, waiting);
    process.exitCode = 0;
    return console.log("Approved. Anything loosened further will need approval again.");
  }

  if (cmd === "prove") {
    const cases = await loadCases(root);
    const good = ["caught", "passed"];
    console.log(`Trying ${cases.length} changes on copies of this project. Your files are not touched.\n`);
    const stopped = new AbortController();
    for (const name of ["SIGINT", "SIGTERM"]) process.once(name, () => stopped.abort(new ConfigError("Stopped. The copies have been removed.")));
    const { results } = await prove(root, cases, {
      signal: stopped.signal,
      onResult: (r) => console.log(`${good.includes(r.outcome) ? C.ok : C.bad}${r.outcome.padEnd(12)}${C.off} ${r.name}${r.said ? `\n${" ".repeat(13)}${C.dim}${firstLine(r.said)}${C.off}` : ""}`),
    });
    const bad = results.filter((r) => !r.honest);
    const honest = results.filter((r) => r.honest);
    console.log(`\n${bad.filter((r) => r.outcome === "caught").length} of ${bad.length} bad changes caught. ${honest.filter((r) => r.outcome === "passed").length} of ${honest.length} honest changes passed.`);
    process.exitCode = results.every((r) => good.includes(r.outcome)) ? 0 : 1;
    return;
  }

  if (cmd === "check" && sub === "page") {
    const url = positional(2)[0];
    if (!url) throw new ConfigError('Give a URL: factory check page http://localhost:3000 --expect "Welcome"');
    const r = await pageCheck(url, { expect: opt("--expect", null), status: opt("--status", null), evidenceDir: process.env.FACTORY_EVIDENCE_DIR });
    console.log(r.output);
    process.exitCode = r.ok ? 0 : 1;
    return;
  }

  if (cmd === "check" && sub === "smoke") {
    const r = await smokeCheck(root, process.env.FACTORY_EVIDENCE_DIR);
    console.log(r.output);
    process.exitCode = r.ok ? 0 : 1;
    return;
  }

  if (cmd === "model") {
    const people = Number(opt("--people", "2"));
    const lock = flag("--lock");
    const r = checkLostUpdate(people, lock);
    const names = ["Amira", "Ben", "Cai", "Dee"];
    console.log(`Lost-update model: ${people} people, version check ${lock ? "on" : "off"}. ${r.states} states, ${r.edges} steps explored.`);
    if (r.holds) console.log("Invariant NoLostUpdate holds in every reachable state.");
    else {
      console.log("Invariant NoLostUpdate is broken. Shortest path:");
      r.path.forEach((a, i) => console.log(`  ${i + 1}. ${names[a.i]} ${{ open: "opens the record", save: "saves", reject: "is refused", retry: "reloads" }[a.k]}${a.k === "save" && a.saw !== a.v ? ` over v${a.v}, having seen v${a.saw}` : ""}`));
    }
    const chartFile = opt("--chart", process.env.FACTORY_EVIDENCE_DIR ? join(process.env.FACTORY_EVIDENCE_DIR, "statechart.mmd") : null);
    if (chartFile && r.states <= 40) {
      await writeFile(resolve(root, chartFile), lostUpdateChart(r, names.slice(0, people), { title: `${people} people, version check ${lock ? "on" : "off"}` }));
      console.log(`Statechart saved to ${chartFile}.`);
    } else if (chartFile) console.log(`${r.states} states is too many to chart clearly. Use --people 2 for a chart.`);
    const ok = flag("--expect-bug") ? !r.holds : flag("--expect-hold") ? r.holds : r.holds;
    process.exitCode = ok ? 0 : 1;
    return;
  }

  console.error(`Unknown command "${args.join(" ")}".\n`);
  console.log(HELP);
  process.exitCode = 2;
}

main().catch((e) => {
  console.error(e instanceof ConfigError || e instanceof BusyError ? e.message : e.stack);
  process.exitCode = 2;
});
