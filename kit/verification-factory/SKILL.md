---
name: verification-factory
description: "Set up the verification factory in the current repo: a lint, type and test gate with CI, a runtime verify skill, a formal check where a bug would be costly, a CLAUDE.md rule table, and the live factory dashboard with its Claude Code hook. Use for /verification-factory or at the start of any new project."
disable-model-invocation: true
---

# Verification factory

Set up this repo so every change has to prove it works before it lands. Work down the poteto pyramid: cheap checks that run on every change first, the operator's attention last.

The operator is Josh. He is learning the tooling, so explain each terminal step in one plain sentence before you run it, and say what its output means after.

## 0. Check pstack

pstack must be installed in Claude Code. Look for a `pstack` folder under `~/.claude/plugins/`. If it is missing, stop and tell Josh to run `install.command` in `~/Projects/verification-factory`, or `claude plugin marketplace add cursor/plugins` then `claude plugin install pstack@cursor-plugins`.

When a step below says to follow a pstack skill, read that skill's `SKILL.md` from pstack's `skills/` folder and follow it, mapping Cursor names with pstack's `docs/harness/claude-code.md`.

## 1. Read the repo

Answer from the code, and ask Josh only what the code cannot tell you:

- Language, framework, package manager.
- How the app starts locally, and what a user touches: web UI, mobile app, CLI, API.
- What lint, type check and test commands exist, and whether CI exists.
- Whether the repo is new (few commits, little code) or established.

## 2. Codebase layer

For a new repo, propose one folder per feature and a shared folder for types, with imports between features banned. Set the ban up with the linter if the stack supports it. For an established repo, describe its current shape and do not restructure it unless Josh asks.

## 3. Static analysis layer

Make sure the repo has one command each for lint, type check and tests, using tools the stack already uses. Add whichever is missing. If the repo is on GitHub, add a CI workflow that runs all three on every push and pull request.

Prove the gate can fail: make a scratch change that breaks a type or a test, run the gate, show it failing, then revert the scratch change and show it passing.

## 4. Verification layer

Runtime: follow pstack's `create-verification-skill` to write `.claude/skills/verify-<app>/` with its feature map, and let it prove itself once end to end.

Formal: look for a promise where a bug costs the most and tests reach least, such as payments, permissions, retries, background jobs, or two people editing the same record. If you find one, name it and ask Josh whether to verify it now. If he says yes, follow pstack's `create-formal-verification-skill`, and read TLA+ results with pstack's `statechart` skill. If nothing qualifies yet, say so and skip it.

## 5. Prose layer

Write or merge `CLAUDE.md` at the repo root with three sections:

- **Commands**: the exact lint, type check, test, dev and verify commands.
- **Layout**: one line per top-level folder.
- **Rules**: a table with the columns Rule and What enforces it. Start with these rows, and fill each "What enforces it" cell with the real command or tool from steps 3 and 4:
  - Done means evidence: the command run and its output.
  - Lint, types and tests pass.
  - The verify skill drives the changed feature and saves proof.
  - No narration comments: `/pstack:no-comments` before each PR.
  - A mistake corrected twice gets encoded: `/pstack:correct`.

A rule with nothing enforcing it says "Not enforced yet" in that cell.

## 6. Wire up the live factory

The `factory` command comes from `~/Projects/verification-factory` (run `npm link` there once if `factory --help` fails).

1. Run `factory init`. It writes `factory.config.json` from the commands it finds and adds `.factory/` to `.gitignore`. The file holds no paths from this machine, so commit it. Open the file and make sure each station runs the commands from steps 3 and 4: lint, types and tests in `static`, the verify skill's scripted check in `runtime`, the formal check in `formal`. Put independent stations in a `parallel` stage.
2. Wire the verify skill into the `runtime` station so it leaves evidence: screenshots and video into `$FACTORY_EVIDENCE_DIR`, or `evidence` globs for files the tool writes elsewhere. Use `factory check page <url> --expect "<text>"` for simple pages. Tag each runtime and formal check with `"features"` from the verify skill's feature map, and make sure no feature shows "no check" on the dashboard. If a formal check uses TLA+, copy `/pstack:statechart`'s `chart.mmd` into `$FACTORY_EVIDENCE_DIR` so the dashboard draws the app's states.
3. Add architecture rules for the codebase layer from step 2: import boundaries between folders, and banned patterns such as timer workarounds. Every rule needs a message saying what to do instead. For a pattern that already appears in the code, set `baseline` to today's count so only new examples fail.
4. Run `factory run` and show Josh the result. Every station should land. If one fails on code you didn't touch, report it as a finding rather than editing the check.
5. Run `factory hook install`. From then on, Claude Code runs the factory each time it finishes a change, and is sent back with the output if a station fails. The hook goes in `.claude/settings.local.json`, which is personal and ignored by git, so it is set up once per machine. Tell Josh to restart Claude Code in this repo.
6. Tell Josh to open `factory dashboard` in a second terminal tab to watch it live.

## 7. Hand off

Reply with a table of each layer, what you set up, and the one command that proves it works. Then list what is left undone and why, and the next command Josh should type.
