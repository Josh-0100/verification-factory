# Live dashboard

A local web page that draws the project's stations as a space statechart and moves the ship as checks start and finish.

## Sub-features

- Station detail with each check's command, output and evidence
- Run history, Lessons panel and this feature map
- Run now button

## How to get to it (user POV)

Run `factory dashboard` in a project with a factory.config.json. The browser opens http://localhost:4321.

## Driving it with the factory CLI

`factory check smoke` starts the dashboard on a spare port, loads the page and the state API, checks the safety rules, and saves a screenshot when Chrome is installed.

## Gotchas

The Run now button works only from the dashboard's own page. Requests from other sites or host names are refused on purpose.
