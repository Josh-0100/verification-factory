# Claude Code Stop hook

After `factory hook install`, Claude Code calls `factory hook` each time it finishes a turn. If the tree changed since the last run, the factory runs every station. On failure it prints a JSON block decision with the failing output, so Claude is sent back to fix it, up to `hook.maxRetries` times. An unchanged tree is let through without a run, unless Claude was sent back to fix a failure in this turn.

## Sub-features

- `hook-install` adds one Stop entry to `<root>/.claude/settings.local.json` (timeout 600) and adds that file to `.gitignore`. Installing again changes nothing. A factory hook already in `<root>/.claude/settings.json` counts as installed and nothing is added. A hook in the local file that calls a different factory path is repointed in place. `hookInstalled(root)` uses the same predicate: false with no settings file, invalid JSON, or only unrelated Stop hooks. The dashboard shows it through `/api/state`.
- `hook-pass` changed tree, all stations pass: no stdout, `state.json` `lastOk: true`, `blocks: 0`.
- `hook-unchanged` same fingerprint as last time, and not sent back in this turn: no run, no stdout.
- `hook-still-failing` same fingerprint, `stop_hook_active: true` after a block: runs again and blocks again, up to `maxRetries`.
- `hook-block` a station fails: stdout `{"decision":"block","reason":"Verification factory: the \"<label>\" station failed…"}`, `blocks` goes up by one.
- `hook-retry-cap` with `stop_hook_active: true`, after `maxRetries` blocks the hook allows the stop.

## How to get to it (user POV)

- `factory hook install` once, then restart Claude Code in the project.
- Claude Code runs `node "<abs path>/bin/factory.mjs" hook` with the Stop hook JSON on stdin.

## Driving it with vf.sh and $B

Preconditions:

- A fresh instance, doctor all `ok`. Claude Code itself is not driven. You play Claude Code by piping its Stop JSON on stdin, which is the same entry point.

- **Install.** Run `$V cli -- hook install`. It prints `Added a Stop hook to …/repo/.claude/settings.local.json.` `cat $($V path)/.claude/settings.local.json` shows one `Stop` command ending in `bin/factory.mjs" hook`. Running it again prints `The factory hook is already in …`.
- **Pass.** Run `echo '{"stop_hook_active":false}' | $V cli -- hook; echo "exit=$?"`. No stdout, `exit=0`. `state.json` has `"lastOk": true`, `"blocks": 0`, and a new run with `trigger` `claude-code`.
- **Unchanged.** Run `echo '{}' | $V cli -- hook`. No stdout, and the run count in `.factory/runs` is unchanged.
- **Block.** Run `printf '// probe\n' >> $($V path)/src/store.mjs`, then `echo '{}' | $V cli -- hook`. Stdout is one JSON object with `"decision":"block"` and a reason naming `Debris sweep`, `comment budget` and `src/store.mjs`, ending `Do not weaken, skip or delete the check to make it pass.` `state.json` has `"lastOk": false`, `"blocks": 1`.
- **Still failing.** Without changing anything, pipe `{"stop_hook_active":true}`. It blocks again and `state.json` has `"blocks": 2`.
- **Retry cap.** Pipe `{"stop_hook_active":true}` twice more. The first blocks (`"blocks": 3`). The second prints nothing (allowed), because `maxRetries` is 3.
- **New turn, old failure.** Pipe `{"stop_hook_active":false}` without changing anything. No stdout and no new run.

## Gotchas

- The hook exits 0 even when it blocks. The proof is the JSON on stdout plus `state.json`, not the exit code.
- `stop_hook_active: false` (or missing) resets the block counter. Only `true` lets it accumulate.
- Without a change, a call with `stop_hook_active` false or missing does nothing. To start the block path again, change the copy again.
- The installed command is an absolute path into the instance copy. It is meaningless after cleanup, but it is saved in the evidence as `instance/claude-settings.local.json`.
- The hook resolves its root from `CLAUDE_PROJECT_DIR`, then `cwd` in the JSON, then `--root`. Do not export `CLAUDE_PROJECT_DIR` when driving an instance, or the hook will run against the real repo.
