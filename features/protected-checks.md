# Protected checks

Compares the checks with the approved version, so a change can't pass by weakening them in silence.

## Sub-features

- Names every loosened limit, baseline, rule, check, station, script, hook setting and test
- Sends Claude back once, then shows the user `NEEDS APPROVAL` at every stop
- `factory approve` accepts exactly what it shows, until the change is undone or merged
- Keeps an approved version for each branch when there is no remote
- `factory check loosened` fails in CI when something was loosened
- Mentions changed lint, TypeScript and test-runner settings, without needing approval
- Leaves tightening, adding, renaming, moving and rewriting tests alone

## How to get to it (user POV)

It runs with the hook, with nothing to set up. Run `factory approve` in your own terminal to accept a change, or ask Claude to undo it.

## Driving it with the factory CLI

`factory check loosened` lists what was loosened and exits 1. `factory approve` asks you to type "approve".

## Gotchas

An agent with terminal access can still get round it. See Limits in docs/reference.md.
