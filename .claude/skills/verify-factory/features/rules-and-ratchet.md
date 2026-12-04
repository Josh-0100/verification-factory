# Rules, checks and ratchet

Users encode lessons as architecture rules in `factory.config.json`: import boundaries and banned patterns, each with a message saying what to do instead and a baseline that can only fall. `factory check …` runs one check by itself, `factory ratchet` lowers baselines and comment budgets to today's counts, and `factory init` writes a starter config for a new project.

## Sub-features

- `rules-pass` `check rules` within baselines, exit 0.
- `rules-fail` a new violation over baseline: the rule id, the file and the rule's message, exit 1.
- `check-comments` `check comments --max N <paths>`: counts by file, fails over budget.
- `check-syntax` `check syntax <paths>`: `N of N files parse.`
- `check-smoke` `check smoke`: every line `pass` (6 on 2026-12-04), covering the page, the state API, the evidence folder guard, and the 403 rules.
- `ratchet-lower` baseline above today's count: `lowered  rule <id>: baseline A → B`, config rewritten.
- `ratchet-held` count above baseline: `held …`, config unchanged.
- `init` in a project without a config: detects lint, types and tests and writes `factory.config.json`, adding `.factory/` to `.gitignore`.

## How to get to it (user POV)

- `factory check rules|comments|syntax|smoke`, `factory ratchet`, `factory init [--force]`.
- The Lessons panel on the dashboard shows rule counts and sparklines after runs.

## Driving it with vf.sh and $B

Preconditions:

- A fresh instance per breaking step, doctor all `ok`.

- **Rules pass.** Run `$V cli -- check rules; echo "exit=$?"`. `exit=0`, and every rule is at or under its baseline.
- **Rules fail.** Run `printf 'console.log(1)\n' >> $($V path)/src/config.mjs`, then `$V cli -- check rules; echo "exit=$?"`. The output includes `RULE only-the-cli-prints: 1 found, 1 over the baseline of 0.`, then `Do this instead: src/ returns results and bin/factory.mjs prints them…`, then `src/config.mjs:<line>  console.log(1)`. `exit=1`. Relaunch afterwards: the probe also prints `1` on every CLI command.
- **Smoke.** Run `$V cli -- check smoke; echo "exit=$?"`. Every line starts `pass`, the last `requests for other host names are refused: 403`. `exit=0`.
- **Syntax.** Run `$V cli -- check syntax bin src test`. It ends `N of N files parse.` (24 of 24 on 2026-12-04).
- **Ratchet lower.** In a fresh instance, set one rule's baseline above 0: `node -e 'const f=process.argv[1],c=require(f);c.rules[0].baseline=2;require("fs").writeFileSync(f,JSON.stringify(c,null,2))' $($V path)/factory.config.json`. Then run `$V cli -- ratchet`. It prints `lowered  rule src-never-imports-cli: baseline 2 → 0` and `Updated factory.config.json. Commit it so the lower numbers stick.`, and the copy's config has `baseline` 0 again.
- **Init.** Run `mkdir -p /tmp/vf-init-$$ && cd /tmp/vf-init-$$ && printf '{"scripts":{"test":"node --test"}}' > package.json && node $($V path)/bin/factory.mjs init`. It prints `Wrote factory.config.json with N stages:`, and `.gitignore` contains `.factory/`. Remove the folder afterwards.

## Gotchas

- Ratchet edits the config in place. Never run it against the real repo while verifying.
- `check comments` counts comment lines in `bin` and `src` only, matching the `sweep` station. Comments in `test/` or `ui/` do not count.
- The Lessons panel hides rules that have always been 0 under "Holding at zero". A rule appears as a card only after it has a non-zero count.
