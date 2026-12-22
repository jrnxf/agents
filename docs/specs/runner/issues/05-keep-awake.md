# The keep-awake

Status: built in PR 437.

The Mac stays awake on power by default. The owner changes that in Settings, through the runner settings path (tools spec section 5.11).

Wave 2. Spec: [the runner](../spec.md), sections 5.6 and 6 (item 3).

## What

1. A pure function in `runner/awake/`. It takes the number of turns that run and the power source (`power` or `battery`). It also takes the setting (`off`, `power`, or `always`). It gives `hold` or `let-go`. The default setting is `power`.
2. A holder that does what the function says. On `hold`, it starts `caffeinate -i -w <pid of the runner>`. On `let-go`, it stops that process. It holds at most one such process.
3. A watch of the power source, which calls the function again at each change. Read the source with a stock tool of macOS (`pmset`) or the IOKit call through `bun:ffi`. Pick one and give the reason in the pull request.
4. The holder and the watch take their process starter and their power reader as arguments. The tests give fakes. One test checks that `pmset -g assertions` lists the assertion while the holder holds. It skips off macOS, because CI runs on Linux. Do not add a macOS runner to CI.

## Why

A Mac that sleeps in the middle of a turn stops the turn. The pick of section 6, item 3 keeps the Mac awake on power only, so a trip on battery does not drain it. `-w` ends the assertion with the runner, also after a crash.

## Acceptance check

- The function gives `hold` only when a turn runs and the setting allows the power source.
- After the last turn ends, no `caffeinate` process of the runner is left.
- `bun preflight` passes.

## Tests

1. "the Mac sleeps in a turn while on power"
2. "the assertion stays after the last turn ends"
3. "the battery drains while a turn runs on a trip"
4. "two turns start two caffeinate processes"

## Dependencies

None.
