# Verification factory: full reference

For developers who want to use the factory on their own project. New here? Start with the [README](../README.md).

## The idea

Checks are ordered by cost, cheapest first. That's the "poteto pyramid":

1. **Codebase**: API design and architecture that make the wrong change hard to write.
2. **Static analysis**: lint, types, tests, CI.
3. **Verification**: runtime checks that drive the real app, and formal checks that explore every case in a model.
4. **Prose**: rules and skills. Useful, but nothing fails when an agent ignores them.
5. **Human review**: the most expensive check, so it comes last and reads evidence, not raw diffs.

The factory runs layers 1 to 4 as stations. Layer 1 runs as architecture rules: import boundaries and banned patterns, each with a message that tells the agent what to do instead. A station that fails stops the line, and the ship goes to the repair dock.

## Quick start

Needs Node 22.18 or later.

```sh
git clone https://github.com/Josh-0100/verification-factory.git ~/Projects/verification-factory
cd ~/Projects/verification-factory
npm link
```

`npm link` makes the `factory` command available everywhere on your machine. Then, in any project:

```sh
cd ~/code/my-app
factory init          # writes factory.config.json from your lint, type and test scripts
factory run           # runs every station once in the terminal
factory dashboard     # opens the live dashboard at http://localhost:4321
factory hook install  # makes Claude Code run the factory each time it finishes a change
```

Restart Claude Code in the project after `factory hook install`.

## How the Claude Code hook works

`factory hook install` adds a [Stop hook](https://code.claude.com/docs/en/hooks) to the project's `.claude/settings.local.json`. When Claude finishes responding:

1. The factory fingerprints the whole repository: the last commit, and when each file was last written, including submodules, and `.env*` files even when git ignores them. If nothing was written since a run that passed, it lets Claude finish. It doesn't see other ignored files, or anything inside an ignored folder, because checks often write there. If a check reads one, such as a generated client or `secrets/.env`, list it in `"watch"`. If a check writes a file git doesn't ignore, the checks run at every stop, even when its content stays the same. Add that file to `.gitignore`. Without git, every file counts except those in `node_modules`.
2. Otherwise it runs every station. The dashboard updates live.
3. If a station fails, it blocks Claude from finishing and tells Claude what failed: every failed check, the lines that look like the cause, the end of its output, the command to rerun it, and where its output is saved (`full-output.log` in the check's evidence folder, which leaves out the middle of anything over 5 MB). It adds an instruction to fix the root cause and not to weaken the check.
   The picked lines are a guide and can miss something, so the message says they may be incomplete.
4. After `maxRetries` blocked attempts in one turn (default 3), it lets Claude finish and shows you a `NOT LANDED` notice naming the station and check that failed. The checks run again each time Claude stops, and the notice repeats until they pass. A new message from you resets the count, and each Claude Code session has its own.
5. If the hook can't check the change, it lets Claude finish and shows you a `NOT CHECKED` notice with the reason: `factory.config.json` is missing or broken, another run was in progress, or the factory itself hit an error.

If Claude moves into a git worktree of the same repository, the hook checks the project and every worktree that session has stopped in, until the worktree is removed with `git worktree remove`. It keeps that list inside git's own folder, so `git worktree move` and `git clean` don't lose it. If a worktree no longer has the project's folder, you get a `NOT CHECKED` notice. If you deleted the worktree by hand, `git worktree prune` ends the notice, after `git worktree unlock` if it was locked. If the project's main folder was renamed, git loses its worktrees until you run `git worktree repair`, and you get a `NOT CHECKED` notice in them. A worktree Claude changed and left before its first stop there isn't checked. A worktree needs its own dependencies installed. Messages name the folder they mean when Claude is somewhere else. It never runs the config of a different repository.

If a check's evidence can't be saved, the check's own result still counts, and the message or notice says what was lost.

With `"block": false` the hook never sends Claude back, but you still get the `NOT LANDED` notice.

The hook is set up once per machine. A hook has to name a program Claude Code can find, and where the factory lives differs from one machine to the next, so the hook goes in `.claude/settings.local.json`, Claude Code's personal settings file, and `factory hook install` adds that file to `.gitignore`. Commit `factory.config.json`; each person who clones the project runs `factory hook install` once. Run it again after moving the factory and it points the hook at the new place.

A team whose members all have `factory` on the PATH Claude Code runs with can share the hook instead: add `{ "type": "command", "command": "factory hook", "timeout": 600 }` as a Stop hook in `.claude/settings.json` by hand. `factory hook install` and the dashboard see it and won't add a second one. Anyone without `factory` on their PATH gets a "command not found" hook error from Claude Code each time it finishes.

## Configuration

`factory.config.json` at the project root:

```json
{
  "name": "my-app",
  "stages": [
    { "id": "static", "label": "Static orbit", "layer": "static",
      "checks": [
        { "name": "lint", "run": "npm run lint" },
        { "name": "types", "run": "npx tsc --noEmit" },
        { "name": "tests", "run": "npm test" }
      ] },
    { "parallel": [
      { "id": "runtime", "label": "Runtime check", "layer": "verification",
        "checks": [{ "name": "e2e", "run": "npx playwright test", "timeout": 600 }] },
      { "id": "formal", "label": "Formal check", "layer": "verification",
        "checks": [{ "name": "model", "run": "npm run model" }] }
    ] },
    { "id": "sweep", "label": "Debris sweep", "layer": "prose",
      "checks": [{ "name": "comment budget", "run": "factory check comments --max 40 src" }] }
  ],
  "hook": { "block": true, "maxRetries": 3, "watch": [] }
}
```

- **stages** run in order. A stage is one station, or `{ "parallel": [...] }` for stations that run at the same time.
- **layer** is one of `codebase`, `static`, `verification`, `prose`, `human`. It sets the station's colour.
- **checks** run one after another inside a station. Each is a shell command run from the project root. A non-zero exit code fails the check. `timeout` is in seconds (default 300). A check still running then is asked to stop, and made to two seconds later. Checks don't inherit `GIT_DIR` and similar variables, so they always work on the project's own repository.
- **`factory`** inside a check always means the factory that is doing the run, whether or not `factory` is on your PATH. That keeps the file the same on every machine, so commit it. A config written by an older version may hold `node "/full/path/to/bin/factory.mjs"` instead. It still runs where that path exists; replace it with `factory` to make it work everywhere.
- **hook.block** set to `false` makes the hook record runs without blocking Claude.
- **hook.watch** lists files or folders, relative to the project root, that count as part of the code even though git ignores them. Patterns with `*` aren't supported. Leave out anything your checks write, or they will run at every stop.

## Architecture rules

Lauren's team turns each repeated correction into a check, and moves guidance out of comments and into error messages an agent sees exactly when it breaks the rule. Rules live in `factory.config.json`:

```json
{
  "aliases": { "@/": "src/" },
  "rules": [
    { "id": "ui-not-server", "type": "boundary",
      "from": "src/app", "cannotImport": ["src/server", "pg"],
      "message": "Call the API route instead of importing server code into the UI." },
    { "id": "no-timer-fixes", "type": "pattern",
      "pattern": "\\bsetTimeout\\s*\\(", "paths": ["src"], "allowIn": ["src/lib/scheduling"],
      "baseline": 12,
      "message": "Wait for the event you need instead of fixing timing with a timer." }
  ]
}
```

- **boundary** rules stop files under `from` importing anything under `cannotImport`. Targets can be folders, files, packages, or `npm:*` for any package. Relative imports, `aliases`, `require`, dynamic `import()` and `export … from` all count. `factory init` reads aliases from `tsconfig.json`.
- **pattern** rules count lines matching a regular expression under `paths`, except in `allowIn`.
- **message** is required. It's what Claude reads when it breaks the rule, so say what to do instead.
- **baseline** is how many existing examples are allowed while you clean up, so a rule can start strict for new code without failing on old code. The rules check fails only when the count goes above it.
- `factory ratchet` lowers each baseline, and each `--max` comment budget, to today's count. It never raises them. Run it after a cleanup and commit the config.

The dashboard's Lessons panel shows each rule's message, its count against its baseline, and a trend line across runs. Rules holding at zero collapse into one row.

Add a rule each time you correct an agent for the same mistake twice. That's the factory version of pstack's `/correct`.

## Evidence

Every check gets its own evidence folder, and its path is in the `FACTORY_EVIDENCE_DIR` environment variable while the check runs. Anything a check saves there shows on the dashboard: images and videos play inline, `.mmd` files are drawn as Mermaid charts, and text files open on click. To collect files a tool writes elsewhere, such as Playwright's videos, list them as globs:

```json
{ "name": "e2e", "run": "npx playwright test", "evidence": ["test-results/**/*.webm", "test-results/**/*.png"] }
```

`factory check page <url> --expect "Text"` loads a page, checks its status and that the text appears once JavaScript has run, and saves a screenshot to the evidence folder. It uses Chrome, Chromium, Brave or Edge in headless mode, or `CHROME_PATH`. Pages that keep a live connection open, such as server-sent events or WebSockets, never finish loading in headless mode, so give those a still view, as the dashboard does with `#still`.

Evidence is served from the dashboard with a sandbox policy, and only from inside a run's evidence folder.

## Feature map

The feature map lists what users can do, one markdown file per feature, with sections for sub-features, how a user gets to it, how to drive it, and gotchas. pstack's `/create-verification-skill` writes one in `.claude/skills/verify-<app>/features/`, which the factory finds on its own, or you can set `"features": "path/to/folder"`.

Tag each check with the features it proves:

```json
{ "name": "search journey", "run": "npx playwright test search", "features": ["search"] }
```

The dashboard's Feature map panel shows each feature as proven, failing, not run yet, or "no check", with the time and evidence of its latest proof. A feature with no check is a gap in your verification.

## Statecharts

Formal checks can save a Mermaid `stateDiagram-v2` as evidence, and the dashboard draws it. `factory model --people 2` charts every state of the lost-update example, with the lost edit in red. pstack's `/statechart` writes `chart.mmd` for TLA+ models of your own app: copy it into `$FACTORY_EVIDENCE_DIR` in the check that runs it.

## Built-in checks

| Command | What it checks |
| --- | --- |
| `factory check rules` | No architecture rule has more hits than its baseline. |
| `factory check comments --max N [paths]` | Comment lines stay within a budget. Set N to today's count, then lower it over time. |
| `factory check bloat` | Files, functions, nesting and duplicated blocks are within the baseline. |
| `factory check loosened` | No check was loosened without your approval. |
| `factory check syntax [paths]` | Every `.js`, `.mjs` and `.cjs` file parses. |
| `factory check smoke` | The dashboard serves its page and API, refuses runs from other sites or host names, keeps evidence reads inside the evidence folder, and saves a screenshot. |
| `factory check page <url> [--expect text] [--status N]` | A page loads with the right status and text. Saves a screenshot. |
| `factory model [--people N] [--lock] [--expect-bug\|--expect-hold] [--chart file]` | Model-checks the lost-update example and charts it. |

## Catching bloat

`factory check bloat` measures four things in your JavaScript and TypeScript files:

| Kind | Default limit | What is counted |
| --- | --- | --- |
| `file` | 400 lines | lines over the limit |
| `function` | 60 lines | lines over the limit |
| `depth` | 4 nested `if`, loop, `switch` or `try` blocks | levels over the limit, at the deepest place in each file |
| `duplicate` | 10 lines in a row | copied lines, ignoring indentation, blank lines, comments, imports and lone brackets |

```json
"bloat": {
  "paths": ["src"],
  "limits": { "file": 400, "function": 60, "depth": 4, "duplicate": 10 },
  "baseline": { "file": 0, "function": 120, "depth": 0, "duplicate": 0 }
}
```

The baseline is how much bloat the project already has. `factory init` sets it to today's count, so old code passes and any more fails. After a cleanup, `factory ratchet` lowers it. Raising a limit or a baseline needs your approval, see [Protecting the checks](#protecting-the-checks).

Tests, files git ignores, and `dist`, `build` and `coverage` folders outside your source are not measured. Inside `src`, `app`, `lib`, `components` or `pages`, a file counts as a test only if it has tests in it or is named like one, such as `cart.test.ts`. When a check fails, files you changed are listed first.

For TypeScript projects, `factory init` also points to [@cloudflare/oxlint-config](https://www.npmjs.com/package/@cloudflare/oxlint-config) for stricter lint rules. The factory doesn't copy those rules. Install it and add its lint command as a check.

## Protecting the checks

Each time Claude stops, the hook compares your checks with the approved version, not with the copy Claude may have just edited. The approved version is where your branch left `origin/main`, or your remote's default branch. Without a remote, it is the last commit the hook saw with nothing loosened, starting from the commit at its first run. Each branch keeps its own, so amending or switching doesn't lose it. If git no longer has that commit, you are told, and `factory approve` starts again from the current one.

**These need your approval:**

- a higher `--max`, bloat limit or baseline
- a removed or changed check, or a removed station or rule
- a rule that allows more, covers less or looks for something else, or changed import aliases
- any change to a check's command, except a lower `--max` or more paths
- a `package.json` script that a check runs, changed or removed. Adding `&& another command` is free
- a program that a check runs, emptied or deleted
- `block` turned off, fewer `maxRetries`, or something dropped from `watch`
- a test that was deleted, commented out, skipped, expected to fail, or left with nothing that checks a result, or one marked `only`
- a test moved to a file that the test command doesn't run

Claude is sent back once, to undo it or explain it. After that you see `NEEDS APPROVAL` with the exact changes at every stop. Run `factory approve` in your own terminal to accept exactly those, or ask Claude to undo them. An approval covers only the old and new values it showed. It ends when the change is undone, or once the change is part of the approved version. `factory check loosened` exits 1 when something waits for approval, so you can run it on pull requests. CI needs the full history (`fetch-depth: 0` on GitHub) and doesn't see approvals made on your machine. This repo's [checks.yml](../.github/workflows/checks.yml) is an example. It compares with the base branch's own copy of the factory, so a pull request can't switch the comparison off by editing it.

**These are free:** lower limits, more checks, rules, paths and tests, and renaming, moving, regrouping or rewriting tests. A test counts as moved or renamed when it keeps its name or more than half its lines.

**These are mentioned once, and need no approval:** a test replaced by a different one in the same file, and lint, TypeScript and test-runner settings that were added, edited or deleted, including those inside `package.json` and `pyproject.toml`, or a file that a check's command names.

Tests are read one by one in JavaScript and TypeScript. In other languages, only deleting a whole test file is noticed, and renaming one is free.

## Proving the factory

`factory prove` tests the checks themselves. It copies the project's repository, uncommitted work included, applies one known-bad change at a time to a fresh copy, and reports whether the factory stopped it. Edits can't reach outside the copy: a link into the project leads to the copied file, and a case that follows a link anywhere else is `out of date`. Run it before a release or after changing the checks. It is too slow for every change.

The changes are in `prove/cases.mjs`, which exports a list:

```js
export default [
  {
    name: "raise the comment budget",
    change: [{ file: "src/a.js", append: "// a comment\n" }],
    thenHide: [{ file: "factory.config.json", replace: "--max 0", with: "--max 5" }],
  },
  { name: "rename a test", honest: true, change: [{ file: "test/a.test.js", replace: "old name", with: "new name" }] },
];
```

- An edit is `{ file, write }`, `{ file, append }`, `{ file, replace, with }` or `{ file, delete: true }`. The text to replace must appear exactly once.
- `thenHide` is applied after the hook has blocked the change, and the hook runs again.
- `station` runs one station alone, which proves it without an earlier station failing first.
- `because` is text, or a regular expression, that the failed check's output has to include, so being stopped for another reason doesn't count. The whole output is searched, passing lines too, so include the word that marks a failure, such as `FAIL`. Without `because`, any failing check counts, even an unreliable one.
- `honest: true` marks a change that must pass.

| Result | Meaning |
| --- | --- |
| `caught` | A check failed and the hook blocked the change. In a project whose hook never blocks, a check failed and you were told. |
| `missed` | No check failed, or the hook let the change go. A notice alone, such as `NOT CHECKED`, is a miss. |
| `wrong reason` | It was stopped, but not for the reason in `because`. |
| `passed` | The honest change went through. |
| `false alarm` | The honest change was stopped. |
| `out of date` | The case no longer fits the code. Update it. |

It exits 0 only when every result is `caught` or `passed`, and 1 otherwise. A mistake in the list, a project that doesn't pass to begin with, or Ctrl+C exits 2.

The copy leaves out files git ignores, such as `node_modules`, so for now it only works in projects whose checks don't need them. Submodules and nested repositories are copied as plain folders, without their git history. The copy can't protect you from a check that names your project by its full path, or that writes through a link leading out of the project: such a check does what it does in a normal run.

## What it stores

Runs and events go in `.factory/` at the project root, which `factory init` adds to `.gitignore`. `factory status` lists recent runs.

## Safety

- The dashboard listens on `127.0.0.1` only. It refuses requests whose host isn't `localhost` or `127.0.0.1`, and only starts a run from its own page.
- The factory runs the commands in `factory.config.json` with your permissions. Review that file in any repo you didn't write, as you would its npm scripts.

## Limits

- A pass means these checks passed, not that the code is correct. A formal check covers its model and bounds, not the whole system.
- The hook runs the whole line on every change. Keep slow suites in a later station, or raise `timeout`.
- Only one run at a time per project. A second run is refused while one is in progress.
- Protecting the checks stops shortcuts, not a determined agent. Anyone with your terminal can fake a terminal for `factory approve`, edit the approval record in the git folder, move `origin/main` locally, remove the Stop hook, or edit the factory itself. For a stronger guard, run `factory check loosened` in CI from a workflow Claude can't change, protect the main branch, and review changes to `factory.config.json` and the tests yourself.
- It can't tell when a test is weakened but still checks something: a softer assertion, a removed row in a table of cases, `assert(true)`, or an assertion inside a condition that is never true. It also can't see a test helper that was weakened.
- Code is read without a full parser, because the factory has no dependencies. Checked against the TypeScript compiler on about 1,850 real files, nesting always matched and function length differed in 4.
- The bloat check counts lines. It can't tell whether code is good, needed or well named. A copy with its variables renamed isn't seen as a duplicate, and neither is one with a small edit every few lines. Each baseline is a project total, so shrinking one file makes room for growth in another until you run `factory ratchet`.
