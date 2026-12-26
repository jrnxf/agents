# A valid name that starts with a quote shows "name not readable"

Status: fixed. Found in a review after PR 850.

The text below records the bug as it was found. The mark and its rule stay. The mark is grey now, not red, because nothing failed. The label is now "quoted by git", in the panel and in section 5.7 of the spec. It is true for each case: the row shows the name as git quotes it. No data exists on what comparable products show: VS Code and GitHub Desktop likely read git with `-z` and show the name as it is (from memory, not checked in their source).

Spec: [the screens of a thread](../spec.md), section 5.7, the Changes part of the thread panel. The mark is in [the thread protocol](../../thread-protocol/spec.md), section 5.3, the `unreadable` row.

## What happens

The runner sends a name as git quotes it, with the `unreadable` mark, when the name is not valid UTF-8, starts with `"` or holds a control byte (`wirePath`, `runner/thread/changes.ts:535`). The protocol spec sets this rule on purpose (`docs/specs/thread-protocol/spec.md:167`).

The panel shows the mark as "name not readable" (`web/src/components/thread/thread-panel.tsx:615-619`). A name such as `"lead.txt` is valid UTF-8, and the runner reads it. Its row still says "name not readable". The commit takes the row by its quoted path.

## Why

The label tells the owner something false about a file that the runner reads.

## What to do

1. Keep the mark and its rule.
2. Change only the label, in the panel and in section 5.7 of this spec (`docs/specs/thread-screens/spec.md:293`), to a text that is true for each case, such as "name shown as git quotes it".
3. Say in the pull request what comparable products show for a quoted name, or say that no data exists.

## Acceptance check

- The row of `"lead.txt` shows the new label.
- The row of a name that is not UTF-8 shows the same label.
- `bun preflight` passes.

## Tests

No new test. The change is a label.

## Dependencies

Thread screens issue 21 changes the same `FileRow` row of `web/src/components/thread/thread-panel.tsx`, and issue 22 adds a mark to it. Open PR 860 changes other sections of this spec (5.3 and 5.8). Each one that lands later rebases on the ones before it.

<!--
Sources of each fact:
- The rule of the mark: read, wirePath at runner/thread/changes.ts:535 and docs/specs/thread-protocol/spec.md:167 on origin/main 195be5f48.
- The label "name not readable": read, web/src/components/thread/thread-panel.tsx:615-619 on origin/main 195be5f48.
- "lead.txt gets unreadable: true in the read, and its commit by the quoted path succeeds: measured, git 2.54.0 on a Mac, on origin/main e20a5f505. wirePath and runner/github/commit.ts are the same on 195be5f48 (read).
- The spec text of the mark: read, docs/specs/thread-screens/spec.md:293 on origin/main 195be5f48.
- PR 860 changes sections 5.3 and 5.8 of this spec: read, its diff at head 921f95cbe.
-->
