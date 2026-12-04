# Architecture rules

Import boundaries and banned patterns, each with a message that tells the agent what to do instead.

## Sub-features

- Boundary rules for folders, files, packages and any package
- Pattern rules with allowed places
- Baselines so old code doesn't fail new rules

## How to get to it (user POV)

Add rules to factory.config.json, then run `factory check rules`. Broken rules show on the dashboard's Architecture rules station.

## Driving it with the factory CLI

`factory check rules` prints each broken rule, its message and the file and line of every hit.

## Gotchas

Pattern rules match text, so a pattern can also match inside a string.
