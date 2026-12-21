# A script that downloads a file is not an edit

Status: built in PR 311.

Wave 3. Spec: [a live run page that does not flicker or jump](../spec.md), decision 4.

## What

1. In `classifyCommand` (`chat/client/outline.ts`), a script call (`SCRIPT`) that writes a file counts as an edit only when a path it writes is inside the work folder. A write to `/tmp`, `/work/dl` or another folder outside the work counts as a run.
2. Use the same idea the file already uses for a script in `/tmp` ("a script in /tmp that does the edit, is no file of the work").

## Why

A `bun -e` call that downloaded a release with `fetch` showed in the fold line as "1 edit · ran 3 commands". The reader expects "edit" to mean a change to the work.

## Acceptance check

- The fold line of a section with a `bun -e` download to a folder outside the work says "ran N commands" with no edit.
- A `bun -e` script that writes a file of the work still counts as an edit.
- `bun preflight` passes.

## Tests

1. "a script that downloads a file outside the work counts as an edit"

## Dependencies

None. The owner decided on this rule (decision 4).
