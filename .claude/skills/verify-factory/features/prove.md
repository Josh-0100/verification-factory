# Prove

`factory prove` tries the bad and honest changes in `prove/cases.mjs` on throwaway copies and reports which the factory catches.

## Sub-features

- `prove-report` one line per change (`caught`, `missed`, `passed`, `false alarm`, `wrong reason`, `out of date`) and a total.
- `prove-exit` exit 0 only when every bad change is caught and every honest one passes.
- `prove-clean` the project's own files are unchanged afterwards.

## How to get to it (user POV)

- `factory prove`, by hand before a release or after changing the factory.

## Driving it with vf.sh and $B

Preconditions:

- A fresh instance, doctor all `ok`. `prove` needs a git repository, so run `git -C $($V path) init -q` first if the copy isn't one.

- **Report.** Run `$V cli -- prove; echo "exit=$?"`. It prints a line per change, then `N of N bad changes caught. N of N honest changes passed.`
- **Clean.** Compare `git -C $($V path) status --short` before and after. They match.

## Gotchas

- `missed` with a notice under it means you were told but the hook didn't block.
- It takes a minute or two. Don't run it beside other test suites: they compete for the same cores.
