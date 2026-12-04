# Ratchet

Lowers each rule's baseline and each comment budget to today's count, so cleanup progress can't slip back.

## Sub-features

- Lowers rule baselines
- Lowers comment budgets in check commands
- Refuses to raise anything

## How to get to it (user POV)

After a cleanup, run `factory ratchet` and commit factory.config.json. The Lessons panel shows the trend.

## Driving it with the factory CLI

`factory ratchet` prints what it lowered and anything over its limit.

## Gotchas

It rewrites factory.config.json with two-space JSON formatting.
