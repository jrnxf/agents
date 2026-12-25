# The docs of `uncounted` say "a new text file", which is no longer true

Status: open. Found in fix round 1 of PR 826, and confirmed by its security re-check. The owner agreed to a follow-up issue, not a change in PR 826.

Spec: [the thread protocol](../spec.md), section 5.3, "The changes of the place".

## What happens

Three texts say that an `uncounted` row is a new text file over 8MB or past the byte budget:

- the doc comment of `uncounted` in `chat/protocol/session.ts:479-482`,
- the doc comment of `uncounted` in `chat/client/thread-panel.ts:327`,
- the `uncounted` row of the field table in section 5.3 of this spec (`docs/specs/thread-protocol/spec.md:165`).

After PR 826, a modified file at mode 000 and a row in a folder that the runner cannot search also get `uncounted`. Neither is always new. The label on screen ("not counted") is still true, so the owner sees no wrong text.

## What to do

Change all three texts to this meaning: "A file whose lines the runner did not count: too large, past the byte budget, or unreadable." Change no code.

`chat/protocol/` was on the stop list of build 3. The change needs the owner's grant, or it goes into the next small docs pull request. Thread protocol issue 22 changes the reader that sets `uncounted`, so the two can land in one pull request.

## Acceptance check

- No text in the repository says that an `uncounted` row is always new.
- `bun preflight` passes.

## Tests

No test. Only comments and the spec change.

## Dependencies

None. PR 826 (merged) added the new causes of `uncounted`.

<!--
Sources of each fact:
- session.ts says "A new text file that the runner did not count: over 8MB, or past the byte budget of one read": read, chat/protocol/session.ts:479-482 on origin/main 16bfeec55.
- thread-panel.ts says "A new file that the runner did not count: no line counts.": read, chat/client/thread-panel.ts:327 on origin/main 16bfeec55.
- The spec table says "true for a new text file that the runner did not count": read, docs/specs/thread-protocol/spec.md:165 on origin/main 16bfeec55.
- A modified file at mode 000 and a row in a closed folder reach the mark: read by the PR 826 re-check, and by the PR 826 writer for the blocked folder and the unreadable file. On origin/main 16bfeec55: unreadable() at runner/thread/changes.ts:990-1029 and uncountUnsearchable() at :1031-1065 (read).
- The label "not counted" is still true: read, web/src/components/thread/thread-panel.tsx:617-619 on origin/main 16bfeec55.
- The new wording: the re-check's proposed fix.
- The owner agreed to a follow-up issue: read, the base ruling on the PR 826 fix round 1 report.
-->
