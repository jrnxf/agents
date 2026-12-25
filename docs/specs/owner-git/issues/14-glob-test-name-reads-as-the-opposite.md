# A commit test name reads as the opposite of its check

Status: open. Found in the review of PR 850. Not built.

Spec: [the owner's git buttons](../spec.md), section 5.2, the commit.

## What happens

The test "a ticked path with glob characters commits other files" is at `runner/github/commit.test.ts:324`. It ticks `[id].tsx` and checks that the commit holds only `[id].tsx`. The other files, `i.tsx` and `d.tsx`, stay out of the commit (`commit.test.ts:331-333`).

So the test checks that no other file is committed. Its name says the opposite.

## Why

A reader takes the name as the behavior, and may think that a glob path commits other files on purpose.

## What to do

Rename the test, such as "a ticked path with glob characters commits only that file". Keep the body as it is.

## Acceptance check

- The new name says what the test asserts.
- `bun preflight` passes.

## Tests

No new test. This renames a test.

## Dependencies

None.

<!--
Sources of each fact:
- The test name and its checks: read, runner/github/commit.test.ts:324-334 on origin/main 78884c641.
-->
