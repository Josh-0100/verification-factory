# Claude Code hook

Claude Code runs the factory each time it finishes a change, and is sent back with the failing output if a station fails.

## Sub-features

- Skips the run when no file in the repository was written since it last passed, counting `.env*` files and anything in `hook.watch`
- Names every failed check, the lines that look like the cause, the command to rerun and the full log
- Blocks again if Claude stops without fixing the failure
- Stops blocking after maxRetries attempts in one turn
- A new message from the user resets the count, and each session has its own
- Compares the checks with the approved version and says what was loosened
- Checks the project and every worktree the session has stopped in, and never another repository's config
- Tells the user when failing work is let go (`NOT LANDED`), every turn until it passes
- Tells the user when a stop couldn't be checked (`NOT CHECKED`)
- Installing twice adds one hook, and a hook already in `.claude/settings.json` counts
- Installing again after the factory moves points the hook at the new place

## How to get to it (user POV)

Run `factory hook install` in the project, then restart Claude Code there. Each person who clones the project does this once: the hook lives in `.claude/settings.local.json`, which git ignores, because it names where the factory is on that machine.

## Driving it with the factory CLI

`echo '{"stop_hook_active":false}' | factory hook` runs it the way Claude Code does. It prints a block decision when a station fails, a `systemMessage` notice when unfinished work is let go, and nothing when the change lands.

## Gotchas

The hook runs every station on every change, so slow suites make Claude wait.
