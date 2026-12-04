# Run the pipeline

A user runs every station from the terminal. The CLI prints each station and check as it goes, ends with `Landed` or `Repair dock: <station>`, exits 0 or 1, and records the run so `factory status` and the dashboard can show it.

## Sub-features

- `run-land` all stations pass, `Landed in Ns, run <id>`, exit 0.
- `run-fail` a station fails, later stages print `skip`, the failing check's output tail is printed, `Repair dock: <id>`, exit 1.
- `run-parallel` `runtime` and `formal` start together after `static`.
- `run-status` `factory status` lists recent runs and prints the latest failure's output.
- `run-busy` a second run while one holds `.factory/run.lock` is refused.

## How to get to it (user POV)

- `factory run` (in this repo: `node bin/factory.mjs run`, or `npm run factory`).
- `factory status`.

## Driving it with vf.sh and $B

Preconditions:

- A fresh instance, doctor all `ok`.

- **Land.** Run `$V cli -- run; echo "exit=$?"`. Stdout shows `→ codebase`, `→ static`, then `→ runtime` and `→ formal` back to back, then `→ sweep`, 7 `pass` lines, and `Landed in …s, run <id>`. `exit=0`.
- **Record.** Run `ls $($V path)/.factory/runs`. One new `<id>.json` whose `trigger` is `cli` and whose `ok` is `true`.
- **Fail.** Run `printf '// probe\n' >> $($V path)/src/store.mjs`, then `$V cli -- run; echo "exit=$?"`. `sweep` prints `FAIL comment budget`. The output contains `1 comment lines in 13 files (budget 0).` and `src/store.mjs`, then `Repair dock: sweep`. `exit=1`.
- **Fail early.** Run `printf 'console.log(1)\n' >> $($V path)/src/config.mjs`, then the run again. `codebase` fails on rule `only-the-cli-prints`, and `static`, `runtime`, `formal` and `sweep` print `skip`.
- **Status.** Run `$V cli -- status`. The newest line reads `failed … cli at <station>`, followed by the failing check's output.
- **Undo.** `$V cleanup` and `$V launch` again. Do not hand-edit the copy back.

## Gotchas

- `exit=$?` after a pipe reports the pipe's last command. Do not pipe `run` into `tail` when you need its exit code.
- The run fingerprint is `fs:` (sizes and mtimes) because this repo is not a git repo. Touching a file changes it.
- A leftover `.factory/run.lock` from a killed run is reclaimed only if its pid is dead or older than 2 hours.
- `Landed` with an empty stage list means the config is wrong, not that the code is good. Check doctor's station count.
