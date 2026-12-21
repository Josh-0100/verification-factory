# Verification factory

An open-source CLI and live dashboard that runs a project's checks as stations and plugs into Claude Code's Stop hook. No runtime dependencies: Node 22.18 or later only.

## Commands

- `npm test` runs the test suite with `node --test test/*.test.mjs`
- `node bin/factory.mjs check syntax bin src test prove` is the lint: every file must parse
- `node bin/factory.mjs check rules` checks the architecture rules
- There is no type check yet: the code is plain JavaScript
- `.claude/skills/verify-factory/scripts/vf.sh launch` starts a scratch copy to drive and prove a change (see the `verify-factory` skill)
- `node bin/factory.mjs run` runs the factory on this repo
- `node bin/factory.mjs prove` tries known-bad changes on copies and reports which are caught. Run it before a release and after changing the factory. It takes a minute or two
- `node bin/factory.mjs dashboard` serves the dashboard at http://localhost:4321

## Layout

- `bin/factory.mjs` is the CLI.
- `src/config.mjs` loads, checks and detects `factory.config.json`.
- `src/runner.mjs` runs stages in order and parallel stations together, writing events to `.factory/`.
- `src/hook.mjs` handles Claude Code's Stop hook and installs it in the personal `.claude/settings.local.json`.
- `src/worktrees.mjs` lists the folders a session has worked in. `src/fingerprint.mjs` tells whether anything changed since the last run. `src/git.mjs` runs git.
- `src/self.mjs` says how this copy of the factory is called. `shim/factory` is what a check's `factory` command runs: the runner puts `shim/` first on PATH, so the config never names a path.
- `src/gitignore.mjs` adds entries to a project's `.gitignore`.
- `src/failure.mjs` finds the lines that name a failure and describes a failed check for the hook and the CLI.
- `src/checks/bloat.mjs` measures length, nesting and duplicates, using `src/checks/shape.mjs`. `src/checks/read-code.mjs` separates code from strings, comments and markup.
- `src/loosened.mjs` finds how the checks were loosened, using `loosened-config.mjs` and `loosened-tests.mjs`. `src/approved.mjs` knows the approved version and what the user approved.
- `src/prove.mjs` tries the changes listed in `prove/cases.mjs` on throwaway copies. When you add a station or a rule about the checks, add a bad change there.
- `src/server.mjs` serves the dashboard, evidence files and the event stream.
- `src/evidence.mjs` gives each check an evidence folder, collects globs, and takes headless Chrome screenshots. `src/features.mjs` reads the feature map and finds each feature's latest proof.
- `src/checks/` holds the built-in checks, including `rules.mjs` for architecture rules. `src/ratchet.mjs` lowers baselines. `src/model/` holds the lost-update model checker.
- `ui/index.html` is the dashboard, one file with no build step.
- `features/` is this repo's own feature map. Tag a check with `"features"` when it proves one.
- `kit/` is the `/verification-factory` skill and global rules. `learn/` is the course. `specs/` is the TLA+ model.

## Rules

| Rule | What enforces it |
| --- | --- |
| Done means evidence: the command run and its output | The factory's Stop hook |
| Failing or unchecked work never leaves without a notice to the user | `test/hook.test.mjs` |
| Lint, types and tests pass | `static` station (`check syntax`, `node --test test/*.test.mjs`). Types: not enforced yet |
| The verify skill drives the changed feature and saves proof | `verify-factory` skill, evidence in `.verify/evidence/`. The `runtime` station's dashboard smoke saves a screenshot each run |
| No narration comments: `/pstack:no-comments` before each PR | `sweep` station, budget 0, for `bin` and `src` |
| A mistake corrected twice gets encoded: `/pstack:correct` | Not enforced yet |
| Architecture rules in `factory.config.json` hold: src/ never imports bin/, the model stays pure, no timer fixes, only the CLI prints, no `process.exit` | `codebase` station, `factory check rules` |
| Every file parses and every test passes | `static` station |
| The dashboard refuses runs from other sites and host names | `runtime` station, `factory check smoke` |
| The version check prevents lost edits, and the checker can still find the bug without it | `formal` station |
| Evidence is only served from inside a run's evidence folder, with a sandbox policy | `runtime` station and `test/evidence.test.mjs` |
| Every feature in `features/` has a check that proves it | Not enforced yet. Look for "no check" in the dashboard's Feature map |
| `init` and `hook install` write no machine path into a file the project commits | `test/portable.test.mjs`, `test/hook.test.mjs` |
| Files, functions, nesting and duplicated blocks don't grow past the baseline | `sweep` station, `factory check bloat` |
| Checks are never loosened without the user approving it. Never run `factory approve` yourself | The Stop hook, `test/loosened.test.mjs` |
| Known-bad changes are caught, and honest ones pass | `factory prove`, run by hand before a release |
| No runtime dependencies | `codebase` station, rule `no-runtime-dependencies` |
