---
name: verify-factory
description: Drive the real verification-factory app (the `factory` CLI and its live dashboard at http://localhost) in an isolated scratch copy and capture proof. Use whenever a change to bin/, src/, ui/ or factory.config.json needs evidence that it works the way a user sees it, not only that `npm test` passes.
---

# Verify the verification factory

The app has two surfaces, both driven here:

- **CLI** `bin/factory.mjs`: `run`, `status`, `hook`, `hook install`, `approve`, `prove`, `model`, `check …`, `ratchet`, `init`. This is the primary surface.
- **Dashboard** `factory dashboard`: a single page (`ui/index.html`) served by `src/server.mjs`, with live events over SSE from `.factory/events.jsonl`.

Every command writes run history to `<root>/.factory/`, and `hook install` writes `<root>/.claude/settings.local.json` and `<root>/.gitignore`. **Never drive the real checkout.** It would pollute the user's run history and Stop hook. Always work in an instance: a scratch copy of the working tree with its own dashboard on its own port. Instances are named, so several can run side by side.

All steps use the helper. Run it from the repo root:

```bash
V=.claude/skills/verify-factory/scripts/vf.sh
```

It finds Node 22.18 or later (nvm first, then PATH, or `VF_NODE_BIN=<bin dir>`) and puts it first on PATH. That matters because checks run through a shell as plain `node …`. Instances live in `$VF_HOME`, which defaults to `$TMPDIR/vf-verify`.

## Launch

```bash
$V launch            # instance "main"; or: $V launch <name>
```

This copies the working tree (without `.git`, `.factory`, `.verify`, `_to_delete`, `logs`, `node_modules`, and Claude's settings and worktrees) to `$VF_HOME/<name>/repo`, and commits it to a new git repository there, so nothing the copy does reaches the real one. That commit is the approved version that loosened checks are compared with. It then starts `node bin/factory.mjs dashboard --root <copy> --port 0 --no-open` there and waits for the log line `Verification factory dashboard: <url>`. Ready means that line appeared **and** `GET <url>/api/state` returned 200. The helper prints:

```
READY http://localhost:60576
instance  …/vf-verify/main
copy      …/vf-verify/main/repo
evidence  <repo>/.verify/evidence/main-YYYYMMDD-HHMMSS
```

The copy is a snapshot taken at launch. After editing code, run `cleanup` and then `launch` again, or you will be testing old code (`doctor` warns about this). Launch refuses to reuse a name whose instance already exists. If launch fails with `ERR_MODULE_NOT_FOUND` or a syntax error, check whether the file exists in the working tree now. The copy can catch an edit that was half-written when it ran. Run `cleanup`, then `launch` once the edit is finished.

`$V url`, `$V path` and `$V evidence` print the URL, the copy and the evidence folder for an instance.

## Doctor

```bash
$V doctor [name]
```

This is read-only. Every line must be `ok` (exit 0) before you drive. It checks that the copy has its own git repository, and that the server pid is alive and is this instance's dashboard (its command contains `--root <copy>`). It also checks that `lsof` shows the pid owns the port, that `/api/state` reports `root` = the copy with no `configError`, and that it has the station count and runs recorded. It warns (`WARN`) when the copy's `bin src ui factory.config.json package.json` differ from the working tree. Run doctor first whenever anything looks off.

## Drive

### CLI

```bash
$V cli [name] -- <factory args>      # runs inside the copy, e.g.
$V cli -- run
$V cli -- status
echo '{"stop_hook_active":false}' | $V cli -- hook
```

To break something on purpose, edit files under `$($V path)`, never under the repo.

### Dashboard

Use gstack's `/browse` skill (the user's rule; never `mcp__claude-in-chrome__*`). Its headless driver is `$B`:

```bash
B=~/.claude/skills/gstack/browse/dist/browse
~/.claude/skills/gstack/bin/gstack-browser-ensure
$B goto "$($V url)"
$B snapshot -i                 # the only interactive ref is [button] "Run now"
```

Stable handles in `ui/index.html`:

| Handle | What it is |
| --- | --- |
| `#runBtn` | Run now. Disabled while a run is in progress or the config failed to load |
| `#pillT` | Status text: `Idle`, `Running`, `Landed`, `Failed at <station label>` |
| `#live` | SSE state: `live`, `reconnecting`, `connecting` |
| `#log div` | Mission log lines, such as `Static orbit › tests: passed in 1.8 s.` |
| `.st[data-k=<id>]` | SVG station node (`launch`, the station ids from config, `landed`, `repair`). Its `aria-label` is `<Label>: <status>` |
| `#detail` | Run summary, or the selected station's checks with command and output |
| `#hist button[data-id]` | Run history entries |
| `#progress` | During a run, in `#detail`: `N of M checks done`, then `Running now: …` |
| `#setup`, `#hookTag` | How runs start: `hook installed` or `hook not installed`, from `/api/state` `hookInstalled` |
| `#lessons` | Rule counts and sparklines from `.factory/metrics.jsonl` |
| `#banner` | Config error or "Can't reach the factory server" |

SVG stations do not show in `snapshot -i`. Click them with `$B js 'document.querySelector(".st[data-k=static]").dispatchEvent(new MouseEvent("click",{bubbles:true}))'` and read state with `$B js`, for example:

```bash
$B js '[...document.querySelectorAll(".st")].map(g=>g.getAttribute("aria-label")).join("\n")'
```

The feature map in `features/` has a recipe for each feature. Read `features/README.md` and cover every entry point it lists for the feature you changed.

## Evidence

Put proof in `$($V evidence)`. That is `<repo>/.verify/evidence/<name>-<stamp>/`, which is gitignored and **survives cleanup**. Cleanup also copies the instance's `server.log`, its `.factory/` store (`instance/factory-store/`) and any `.claude/settings.local.json` into it.

Proof standards:

- Exercise the real user path: click Run now, type the CLI command, pipe hook JSON on stdin. Do not call `runPipeline` or write `.factory/` files by hand.
- Capture the action and the resulting state: a screenshot before (`$B screenshot $EV/01-before.png`) and after, plus the mission log and station `aria-label`s as text.
- Verify the side effects too: a new `.factory/runs/<id>.json` in the copy with the right `trigger` (`cli`, `dashboard`, `claude-code`), events in `events.jsonl`, `state.json` after a hook, `.claude/settings.local.json` after `hook install`. Confirm the real repo's `.factory/runs` did not change.
- A failing case is proof too. When a change is meant to block, show the block (a JSON `decision: "block"` from the hook, `Failed at …` in the pill), not only the happy path.
- Read each screenshot back before citing it.

## Cleanup

```bash
$B closetab
$V cleanup [name]
```

This stops only the pid recorded for that instance, and only if its command line is that instance's dashboard. It never kills by process name. It then saves the logs and store to evidence and deletes `$VF_HOME/<name>`. Run it after every attempt, failed ones included. `$V list` shows leftover instances. Confirm the evidence folder still exists afterwards.

## Helpers

`scripts/vf.sh` is the only helper (`$V help` lists its commands). It is executable. Every command above is the full invocation.
