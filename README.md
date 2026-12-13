# Verification factory

Every change has to prove it works before it lands. The verification factory runs your project's checks as a line of stations, shows a live space-themed dashboard of the change moving through them, and plugs into Claude Code so an agent can't call a change done while a check is failing.

It's built on the ideas in Lauren Tan's talk on trusting coding agents, and her [pstack](https://github.com/cursor/plugins/tree/main/pstack) plugin. This project isn't affiliated with her or with Cursor.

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
git clone <this repo> ~/Projects/verification-factory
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

1. The factory fingerprints the working tree. If nothing changed since the last run, it lets Claude finish, unless it has just sent Claude back to fix a failure in this turn.
2. Otherwise it runs every station. The dashboard updates live.
3. If a station fails, it blocks Claude from finishing and sends back the failing check's output, with an instruction to fix the root cause and not to weaken the check.
4. After `maxRetries` blocked attempts in one turn (default 3), it lets Claude finish and leaves the failure on the dashboard for you. A new message from you resets the count.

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
  "hook": { "block": true, "maxRetries": 3 }
}
```

- **stages** run in order. A stage is one station, or `{ "parallel": [...] }` for stations that run at the same time.
- **layer** is one of `codebase`, `static`, `verification`, `prose`, `human`. It sets the station's colour.
- **checks** run one after another inside a station. Each is a shell command run from the project root. A non-zero exit code fails the check. `timeout` is in seconds (default 300).
- **`factory`** inside a check always means the factory that is doing the run, whether or not `factory` is on your PATH. That keeps the file the same on every machine, so commit it. A config written by an older version may hold `node "/full/path/to/bin/factory.mjs"` instead. It still runs where that path exists; replace it with `factory` to make it work everywhere.
- **hook.block** set to `false` makes the hook record runs without blocking Claude.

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
| `factory check syntax [paths]` | Every `.js`, `.mjs` and `.cjs` file parses. |
| `factory check smoke` | The dashboard serves its page and API, refuses runs from other sites or host names, keeps evidence reads inside the evidence folder, and saves a screenshot. |
| `factory check page <url> [--expect text] [--status N]` | A page loads with the right status and text. Saves a screenshot. |
| `factory model [--people N] [--lock] [--expect-bug\|--expect-hold] [--chart file]` | Model-checks the lost-update example and charts it. |

## What it stores

Runs and events go in `.factory/` at the project root, which `factory init` adds to `.gitignore`. `factory status` lists recent runs.

## Safety

- The dashboard listens on `127.0.0.1` only. It refuses requests whose host isn't `localhost` or `127.0.0.1`, and only starts a run from its own page.
- The factory runs the commands in `factory.config.json` with your permissions. Review that file in any repo you didn't write, as you would its npm scripts.

## Limits

- A pass means these checks passed, not that the code is correct. A formal check covers its model and bounds, not the whole system.
- The hook runs the whole line on every change. Keep slow suites in a later station, or raise `timeout`.
- Only one run at a time per project. A second run is refused while one is in progress.

## Also in this repo

- `kit/` has the `/verification-factory` Claude Code skill and global rules for `~/.claude/CLAUDE.md`. `install.command` (macOS) installs pstack, the skill and the rules.
- `learn/` has a course on how all this works, the original explainer page, and an Anki deck.
- `specs/SharedRecord.tla` is the lost-update model in TLA+, for pstack's `/statechart`.
- `features/` is the factory's own feature map.

## Development

```sh
npm test              # 48 tests on config, rules, runner, hook, portability, evidence, features, checks and the model
node bin/factory.mjs run   # the factory verifies itself
```

## Licence

MIT
