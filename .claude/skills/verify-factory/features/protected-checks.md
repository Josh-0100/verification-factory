# Protected checks

The hook compares the config, the scripts it runs and the tests with the approved version: `origin/main`, or the last approved commit when there is no remote. Loosening them blocks once, then shows `NEEDS APPROVAL` until the user approves or it is undone.

## Sub-features

- `loosen-block` the first stop after loosening: a block naming each change.
- `loosen-notice` later stops: a `systemMessage` with `NEEDS APPROVAL`.
- `approve` types "approve" in a terminal: the notice ends.
- `approve-refused` without a terminal: `Not approved`, exit 1.

## How to get to it (user POV)

- Any stop with the hook installed, `factory check loosened`, `factory approve`, and the end of `factory run`.

## Driving it with vf.sh and $B

Preconditions:

- A fresh instance that is a git repository with a commit.

- **Block.** Run `sed -i '' 's/--max 0/--max 5/' $($V path)/factory.config.json`, then `echo '{}' | $V cli -- hook`. The reason says the limit `was raised from 0 to 5`.
- **Notice.** Run the hook again. It prints `NEEDS APPROVAL` and no `decision`.
- **Refused.** Run `echo approve | $V cli -- approve; echo "exit=$?"`. It prints `Not approved` and `exit=1`.

## Gotchas

- Approvals are kept for each branch in `verification-factory-approved/` inside the repository's own git folder, so a new clone starts without them.
