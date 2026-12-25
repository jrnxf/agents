# The proxy redaction has no test row for closing text before the head

Status: open. Found in a follow-up list after PR 774. Not built. The test row waits for PR 871.

Spec: [the runner](../spec.md).

## What happens

Claude Code prints a bad proxy setting as it is, in a line such as `Invalid proxy URL in HTTPS_PROXY: "<value>" cannot be parsed as a URL.` The value can hold a password. `hideProxyUser` redacts the whole value (`runner/drivers/claude/driver.ts:420-428`):

1. It finds the head, `Invalid proxy URL in <KEY>: "` (`proxyHead`, `driver.ts:398`).
2. It finds the last closing text, `" cannot be parsed as a URL.` (`proxyTail`, `driver.ts:399`), with `lastIndexOf`.
3. When the closing text ends before the head (`end < start`), it redacts all text after the head.

The table test of the cause is at `runner/drivers/claude/driver.test.ts:988-1062`. It has a row for closing text inside the password (`:1019-1023`), and a row for a line with no closing text (`:1024-1028`). It has no row for a line where the closing text comes before the head and not after it.

## Why

Only that row reads the `end < start` branch with an `end` that is not -1. A change to `end === -1 ? ""` passes every row of the table today. But for such a line, `line.slice(end)` then starts before the head, and the password after the head shows in the thread.

## What to do

Add one row to the table: a first line with the closing text, then the head and a password, and no closing text after it. Expect the text up to the head, then `[redacted]`.

## Acceptance check

- The new row fails when the branch reads `end === -1 ? ""`, and passes with `end < start ? ""`.
- `bun preflight` passes.

## Tests

One row in the table of `driver.test.ts`. It guards a named leak: the password of a proxy setting in the thread.

## Dependencies

The test row waits for PR 871. That PR changes `driver.ts:404-436`.

<!--
Sources of each fact:
- hideProxyUser, proxyHead and proxyTail: read, runner/drivers/claude/driver.ts:398-428 on origin/main 164722353.
- The table rows: read, runner/drivers/claude/driver.test.ts:988-1062 on origin/main 164722353.
- Claude Code prints the value raw: the comment at driver.test.ts:977-980 on origin/main 164722353.
- PR 871 changes driver.ts:404-436: the hunk check of the coordinator on 2026-12-25.
-->
