# Prove

Tries known-bad changes on a throwaway copy of the project and reports which ones the factory catches.

## Sub-features

- Bad changes that must be stopped, each for the right reason
- Bad changes hidden afterwards by weakening a check
- Honest changes that must pass
- Cases that no longer fit the code are reported as out of date

## How to get to it (user POV)

Run `factory prove` before a release, or after changing the factory or its checks. The changes are listed in `prove/cases.mjs`.

## Driving it with the factory CLI

`factory prove` prints one result per change and exits 1 unless every bad change is caught and every honest one passes.

## Gotchas

A notice alone counts as missed. It runs the checks once or twice per change, so it takes minutes and isn't part of the every-change run. The project has to pass before it starts.
