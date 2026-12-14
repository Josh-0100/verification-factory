# Claude Code hook

Claude Code runs the factory each time it finishes a change, and is sent back with the failing output if a station fails.

## Sub-features

- Skips the run when no files changed, unless Claude was just sent back to fix a failure
- Blocks again if Claude stops without fixing the failure
- Stops blocking after maxRetries attempts in one turn
- A new message from the user resets the count
- Installing twice adds one hook, and a hook already in `.claude/settings.json` counts
- Installing again after the factory moves points the hook at the new place

## How to get to it (user POV)

Run `factory hook install` in the project, then restart Claude Code there. Each person who clones the project does this once: the hook lives in `.claude/settings.local.json`, which git ignores, because it names where the factory is on that machine.

## Driving it with the factory CLI

`echo '{"stop_hook_active":false}' | factory hook` runs it the way Claude Code does. It prints a block decision when a station fails and nothing when the change lands.

## Gotchas

The hook runs every station on every change, so slow suites make Claude wait.
