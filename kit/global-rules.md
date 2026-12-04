<!-- verification-factory:start -->
## How I want code built: the verification factory

- Done means evidence. Show the command you ran and its output. "It compiles" is not evidence. If a check could not run, say the result is inconclusive.
- Fix root causes, not symptoms. No timers, retries or guards that hide a bug.
- No narration comments. Make code obvious with names and types instead. Run `/pstack:no-comments` before a PR.
- When I correct the same mistake twice, suggest `/pstack:correct` so the lesson becomes a type, lint or test. If the project has a `factory.config.json` and the lesson is an import boundary or a banned pattern, add it there as a rule with a message that says what to do instead, and a baseline set to today's count.
- Use `/pstack:poteto-mode` for any non-trivial task.
- In a repo with no CLAUDE.md rule table, suggest `/verification-factory`.
- Explain terminal steps in plain words before running them. I'm still learning the tooling.
<!-- verification-factory:end -->
