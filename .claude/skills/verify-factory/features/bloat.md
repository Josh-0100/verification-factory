# Bloat check

`factory check bloat` measures file length, function length, nesting depth and duplicated blocks against the `bloat` limits and baselines in `factory.config.json`.

## Sub-features

- `bloat-pass` one `pass` line per kind, exit 0.
- `bloat-fail` a `BLOAT` line, `Do this instead:` and each place as `file:line`, exit 1.
- `bloat-ratchet` `factory ratchet` lowers a baseline after a cleanup.

## How to get to it (user POV)

- `factory check bloat`, or the last station of `factory run`.

## Driving it with vf.sh and $B

Preconditions:

- A fresh instance.

- **Pass.** Run `$V cli -- check bloat; echo "exit=$?"`. Four `pass` lines and `exit=0`.
- **Fail.** Run `node -e 'console.log("export const n = 1;\n".repeat(500))' > $($V path)/src/big.mjs`, then the check again. It prints `BLOAT file`, `src/big.mjs:1` and `exit=1`.

## Gotchas

- Delete `src/big.mjs` afterwards.
