# The name of a failed-delete test does not say what it checks

Status: open. Found in the review of PR 843. Not built.

Spec: [the runner](../spec.md), section 5.5, the restart rule.

## What happens

The test "a failed delete resumes the turn of a thread the owner deletes" is at `runner/core/core.test.ts:2186`. It breaks the store, sends a `thread.delete`, and expects the delete to throw. Then it checks three things:

- The driver gets `start`, `stop`, `resume` and `stop` (`core.test.ts:2214-2219`).
- The list never shows `gone` for the thread (`:2221`).
- The list shows the thread as `failed` (`:2222-2224`).

The name says only "resumes the turn". It does not say that the thread opens again from the store, that it never shows as gone, or that it ends as failed.

## Why

A reader who looks for the test of a failed delete does not find it by its name. A later change that breaks the `gone` or the `failed` check reads as a break of a resume.

## What to do

Rename the test so its name says what it checks. For example: "a delete that fails opens the thread again, never shows it as gone, and shows it as failed". Keep the body as it is.

## Acceptance check

- The new name names the outcome that the test asserts.
- `bun preflight` passes.

## Tests

No new test. This renames a test.

## Dependencies

None.

<!--
Sources of each fact:
- The test name and its checks: read, runner/core/core.test.ts:2186-2226 on origin/main 78884c641.
-->
