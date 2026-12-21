# Bloat check

Stops files, functions, nesting and copied blocks from growing, while leaving old code alone.

## Sub-features

- Limits for file length, function length, nesting depth and duplicated blocks
- A baseline for each, lowered by `factory ratchet`
- Every failure names the place and what to do instead
- `factory init` starts the baselines at today's counts

## How to get to it (user POV)

`factory init` adds it to JavaScript and TypeScript projects. Run it alone with `factory check bloat`.

## Driving it with the factory CLI

`factory check bloat` prints one line per kind and exits 1 when any is over its baseline.

## Gotchas

Tests and files git ignores are not measured.
