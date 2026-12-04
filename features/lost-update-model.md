# Lost-update model

Model-checks two or three people editing one shared record and draws the app's states as a statechart.

## Sub-features

- Shortest path to a lost edit
- Statechart with bug states in red
- With and without a version check on save

## How to get to it (user POV)

Run `factory model --people 2`, or open the Formal check station on the dashboard to see the statecharts.

## Driving it with the factory CLI

`factory model --people 2 --expect-bug --chart chart.mmd` prints the bug path and saves the chart.

## Gotchas

Charts are drawn only up to 40 states, so use 2 people for a readable chart.
