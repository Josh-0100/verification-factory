# Lost-update model checker

`factory model` explores every order of open, save, reject and reload for N people editing one record. Without the version check it prints the shortest path to a lost edit. With `--lock` it proves `NoLostUpdate` holds in every reachable state. The `formal` station runs both.

## Sub-features

- `model-bug` `--people 2` without `--lock`: invariant broken, 4-step path, exit 1.
- `model-expect-bug` the same with `--expect-bug`: exit 0.
- `model-hold` `--people 3 --lock --expect-hold`: holds, exit 0.
- `model-station` the `formal` station passes both checks inside a run.

## How to get to it (user POV)

- `factory model [--people N] [--lock] [--expect-bug|--expect-hold]`.
- The Formal check station on the dashboard, or in `factory run` output.

## Driving it with vf.sh and $B

Preconditions:

- Any healthy instance. The model is pure, so no state is written.

- **Find the bug.** Run `$V cli -- model --people 2; echo "exit=$?"`. Output: `Lost-update model: 2 people, version check off. 13 states, 14 steps explored.`, then `Invariant NoLostUpdate is broken. Shortest path:` and steps `Amira opens the record`, `Ben opens the record`, `Amira saves`, `Ben saves over v1, having seen v0`. `exit=1`.
- **Expect the bug.** Add `--expect-bug`. The output is the same, with `exit=0`.
- **Prove the fix.** Run `$V cli -- model --people 3 --lock --expect-hold; echo "exit=$?"`. Output: `… 3 people, version check on. 104 states, 162 steps explored.` and `Invariant NoLostUpdate holds in every reachable state.` `exit=0`.
- **In the pipeline.** After a dashboard run, click `.st[data-k=formal]`. `#detail` shows `lock prevents lost edits` and `checker can find the bug`, both `passed`.

## Gotchas

- State and step counts are part of the proof. A change that lowers them without explanation may have shrunk the explored space.
- `--people` above 4 has no display names (only Amira, Ben, Cai and Dee), and the state space grows fast.
- `specs/SharedRecord.tla` models the same race. This recipe does not run TLC.
