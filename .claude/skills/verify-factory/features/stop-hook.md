# Claude Code Stop hook

After `factory hook install`, Claude Code calls `factory hook` each time it finishes a turn. If any file was written since the last run, the factory runs every station. On failure it prints a JSON block decision with the failing output, so Claude is sent back to fix it, up to `hook.maxRetries` times. A tree that hasn't changed since it passed is let through without a run. One that failed is checked again, and only blocks if it changed or Claude was sent back to fix it in this turn. Whenever failing or unchecked work is let through, it prints `{"systemMessage":…}`, which Claude Code shows the user.

## Sub-features

- `hook-install` adds one Stop entry to `<root>/.claude/settings.local.json` (timeout 600) and adds that file to `.gitignore`. Installing again changes nothing. A factory hook already in `<root>/.claude/settings.json` counts as installed and nothing is added. A hook in the local file that calls a different factory path is repointed in place. `hookInstalled(root)` uses the same predicate: false with no settings file, invalid JSON, or only unrelated Stop hooks. The dashboard shows it through `/api/state`.
- `hook-pass` changed tree, all stations pass: no stdout, `state.json` `lastOk: true`, no file in `.factory/blocks/` for this session.
- `hook-unchanged` same fingerprint as last time, and not sent back in this turn: no run and no stdout if it passed. If it failed, it runs again, and prints a `NOT LANDED` notice if it still fails.
- `hook-still-failing` same fingerprint, `stop_hook_active: true` after a block: runs again and blocks again, up to `maxRetries`.
- `hook-block` a station fails: stdout `{"decision":"block","reason":"Verification factory: the \"<label>\" station failed…"}`, and the count in `.factory/blocks/<session_id>` goes up by one (`unnamed` when the input has no `session_id`).
- `hook-message` the reason names every failed check, then gives the lines that look like the cause, the end of the output, `Rerun it with:` and `Saved output: .factory/runs/<id>/evidence/…/full-output.log`, within 10,000 characters.
- `hook-retry-cap` with `stop_hook_active: true`, after `maxRetries` blocks the hook allows the stop with a `NOT LANDED` notice.
- `hook-not-checked` a missing or broken config, or a run already in progress: allows the stop with a `NOT CHECKED` notice.

## How to get to it (user POV)

- `factory hook install` once, then restart Claude Code in the project.
- Claude Code runs `node "<abs path>/bin/factory.mjs" hook` with the Stop hook JSON on stdin.

## Driving it with vf.sh and $B

Preconditions:

- A fresh instance, doctor all `ok`. Claude Code itself is not driven. You play Claude Code by piping its Stop JSON on stdin, which is the same entry point.

- **Install.** Run `$V cli -- hook install`. It prints `Added a Stop hook to …/repo/.claude/settings.local.json.` `cat $($V path)/.claude/settings.local.json` shows one `Stop` command ending in `bin/factory.mjs" hook`. Running it again prints `The factory hook is already in …`.
- **Pass.** Run `echo '{"stop_hook_active":false}' | $V cli -- hook; echo "exit=$?"`. No stdout, `exit=0`. `state.json` has `"lastOk": true`, and there is a new run with `trigger` `claude-code`.
- **Unchanged.** Run `echo '{}' | $V cli -- hook`. No stdout, and the run count in `.factory/runs` is unchanged.
- **Block.** Run `printf '// probe\n' >> $($V path)/src/store.mjs`, then `echo '{}' | $V cli -- hook`. Stdout is one JSON object with `"decision":"block"` and a reason naming `Debris sweep`, `comment budget` and `src/store.mjs`, ending `Do not weaken, skip or delete the check to make it pass.` `state.json` has `"lastOk": false` and `.factory/blocks/unnamed` holds `1`.
- **Still failing.** Without changing anything, pipe `{"stop_hook_active":true}`. It blocks again and `.factory/blocks/unnamed` holds `2`.
- **Retry cap.** Pipe `{"stop_hook_active":true}` twice more. The first blocks (count `3`). The second prints a `systemMessage` with `NOT LANDED` (allowed), because `maxRetries` is 3.
- **New turn, old failure.** Pipe `{"stop_hook_active":false}` without changing anything. A new run and the same `NOT LANDED` notice.
- **Broken config.** Run `printf '{' > $($V path)/factory.config.json`, then pipe `{}`. A `systemMessage` with `NOT CHECKED` and no new run.

## Gotchas

- The hook exits 0 even when it blocks. The proof is the JSON on stdout plus `state.json`, not the exit code.
- `stop_hook_active: false` (or missing) resets the block counter. Only `true` lets it accumulate.
- Without a change, a call with `stop_hook_active` false or missing never blocks. To start the block path again, change the copy again.
- The installed command is an absolute path into the instance copy. It is meaningless after cleanup, but it is saved in the evidence as `instance/claude-settings.local.json`.
- The hook resolves its root from `CLAUDE_PROJECT_DIR`, then `cwd` in the JSON, then `--root`. If `cwd` is in another worktree of that same repository, it checks that worktree too, and remembers it for the session in `verification-factory/<session_id>` inside that worktree's git folder. Do not export `CLAUDE_PROJECT_DIR` when driving an instance, or the hook will run against the real repo.
