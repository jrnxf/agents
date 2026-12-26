# The line that passes the owner mode to the driver has no test

Status: open. Found in the review of PR 772. Not built.

Spec: [the runner](../spec.md), section 5.3, the driver.

## What happens

`runner/main.ts:308` passes the owner mode to the Claude driver: `ownerMode: () => settings().ownerMode ?? ""`. The driver reads it to refuse `ExitPlanMode` in a thread that the owner set to plan mode (`runner/drivers/claude/driver.ts:686`).

No test runs this line of `main.ts`. `runner/mcp/server.test.ts:736` has a copy of the same line in its own setup, so a break in `main.ts` does not fail it.

## Why

If the line goes or reads the wrong field, the driver gets no owner mode. Then an agent can leave a plan mode that the owner set, and no test fails.

## What to do

1. Score the test first, by the repo rule in `docs/testing.md`. A test that scores under 60 is not added.
2. If it scores 60 or more, add a test that builds the driver options through the code of `main.ts`, not a copy.
3. If it scores under 60, close this issue with no test, and say the score.

## Acceptance check

- The score is written in the pull request or in this file.
- `bun preflight` passes.

## Tests

Score the test first. The bug name to score is "an owner plan mode does not reach the driver from the runner start". Under 60 of 100, do not add it.

## Dependencies

None.

<!--
Sources of each fact:
- The wiring line: read, runner/main.ts:308 on origin/main 78884c641.
- The driver reads ownerMode for ExitPlanMode: read, runner/drivers/claude/driver.ts:682-693 on origin/main 78884c641.
- server.test.ts copies the line: read, runner/mcp/server.test.ts:736 on origin/main 78884c641.
- No other test names ownerMode in runner/: read, a search of runner/ tests on origin/main 78884c641.
-->
