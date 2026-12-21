# Verification factory verification map

The maintained source for verifying what a user of verification-factory sees: the `factory` CLI and the live dashboard. Read this index, then use the matching feature file as the recipe.

## Baseline preconditions

- `V=.claude/skills/verify-factory/scripts/vf.sh`, run from the repo root.
- `$V launch [name]` printed `READY <url>` and `$V doctor [name]` is all `ok`.
- The instance is fresh: launched after your last code edit, with no runs (doctor shows `0 runs recorded`) unless a recipe says otherwise.
- The copy's `factory.config.json` is the repo's own: 5 stations (`codebase`, `static`, `runtime` ∥ `formal`, `sweep`) and 6 rules at baseline 0.
- Never drive the real checkout or an instance this run did not launch.

## Driving conventions

- Terminal actions: `$V cli [name] -- <factory args>`. They run inside the copy.
- Browser actions: gstack `$B` (see SKILL.md). Read state through the ids in SKILL.md's handle table, not screen positions.
- Break things only inside `$($V path)`. Each recipe says what to break and how to undo it. Relaunching works too.
- One instance per recipe that changes code or config, so a broken copy never leaks into the next recipe.

## Proof and skip reporting

- CLI proof: the command, its stdout, and its exit code (`echo "exit=$?"`).
- Dashboard proof: a screenshot before and after the action, plus the `#pillT`, `#log div` and station `aria-label` text.
- Side-effect proof: the new `.factory/runs/<id>.json` in the copy (id, trigger, ok, per-station ok), plus `state.json` or `.claude/settings.local.json` where the feature writes them.
- Save everything under `$($V evidence)`, named `<feature-id>-<step>.<ext>`.
- Report an entry point you could not reach with the command you tried and the unmet precondition. Never report it as verified through a different entry point.

## Feature entry contract

Each feature file has an H1, one paragraph on the user-visible behaviour, then exactly these H2s in order: `Sub-features`, `How to get to it (user POV)`, `Driving it with vf.sh and $B` (starting with `Preconditions:`), `Gotchas`.

## Features

- [Run the pipeline](./run-pipeline.md): `factory run` and `factory status`, landing and failing at the repair dock.
- [Dashboard](./dashboard.md): live statechart, Run now, station detail, run history, request safety rules.
- [Claude Code Stop hook](./stop-hook.md): `hook install`, and `hook` allowing, skipping unchanged trees, and blocking with the failure.
- [Lost-update model checker](./model-check.md): `factory model` finds the bug without the version check and proves it holds with it.
- [Rules, checks and ratchet](./rules-and-ratchet.md): `check rules|comments|syntax|smoke`, `ratchet`, `init`.
- [Bloat](./bloat.md): files, functions, nesting and duplicates against a baseline.
- [Protected checks](./protected-checks.md): loosened checks block once, then need approval.
- [Prove](./prove.md): `factory prove` tries known-bad changes on copies and reports which are caught.
