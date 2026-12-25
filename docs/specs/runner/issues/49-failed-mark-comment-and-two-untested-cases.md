# The failed-mark comment leaves out its reason, one guard is dead, and two cases have no test

Status: done in PR 872. Found in the review of PR 865. All three items are done. PR 872 adds the test of a failed write of the mark: a second read found that it passes the five rules of `docs/testing.md`, because without the `catch` the host stays open, so the first score of 10 was too low. The test of a process death during the halt scored 40 and was not added: the mark is written before the halt on both paths, and a unit test cannot kill the process at a fixed point.

Spec: [the runner](../spec.md), section 5.5, the restart rule.

## What happens

`markCheckFailed` stores the failed mark of a host that the restart check stops (`runner/thread/host.ts:1430-1444`). Three small flaws remain after PR 865:

1. The doc comment says that the next start keeps the time of this stop (`host.ts:1431-1432`). It does not say why that matters. The hub copy keys its "Failed" push to that time. So a new time gives a new push at each start.
2. `fail()` calls it only when `recovering && !closed && !deleting` (`host.ts:1451`). `recover` and the `thread.delete` command both run through `serial` (`host.ts:2595-2597`, `:2229-2233`). So `deleting` cannot be true while the host recovers, and `!deleting` there is dead.
3. Two cases have no test: a failed write of the mark (the `catch` at `host.ts:1441-1443`), and a process death during the halt. The PR 865 commit says the second is not tested.

## Why

The comment hides the reason for the mark, so a later change can drop it and bring back the repeated push. The dead guard makes a reader look for a case that cannot happen.

## What to do

1. Add the hub copy reason to the doc comment of `markCheckFailed`.
2. Remove `!deleting` from the guard in `fail()`, or say in a comment why it stays.
3. Score a test for each of the two cases first. Add one only when it scores 60 or more.

## Acceptance check

- The comment names the push key of the hub copy.
- The guard has no dead term, or a comment says why it stays.
- `bun preflight` passes.

## Tests

Score each test first, by the repo rule in `docs/testing.md`: under 60, do not add it. The first bug name to score is "a failed write of the failed mark still throws the error of the check". The second is "a process death during the halt keeps the failed mark".

## Dependencies

None.

<!--
Sources of each fact:
- markCheckFailed and its comment: read, runner/thread/host.ts:1430-1444 on origin/main 78884c641.
- The guard in fail(): read, runner/thread/host.ts:1446-1454 on origin/main 78884c641.
- recover and thread.delete run through serial: read, runner/thread/host.ts:2229-2233 and :2593-2614 on origin/main 78884c641.
- The push key of the hub copy uses stateSince: read, the PR 865 commit message (d1cb4df23) and docs/specs/thread-protocol/issues/10-summary-facts.md on origin/main 78884c641.
- The process death during the halt is not tested: read, the PR 865 commit message (d1cb4df23).
-->
