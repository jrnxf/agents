# "Open in editor" shows on a row whose file cannot open

Status: open. Found in the security re-check of PR 826 (fix round 1).

Spec: [the screens of a thread](../spec.md), section 5.7, the Changes part of the thread panel. The button comes from desktop shell [issue 17](../../desktop-shell/issues/17-open-in-editor.md).

## What happens

In the shell, each row of the changes view that is not deleted shows the "Open in the editor" button on hover. After PR 826, a row in a folder that the runner cannot search stays as an uncounted row with no `deleted` mark (`uncountUnsearchable`, `runner/thread/changes.ts:1031-1065`). Its file cannot open, but the button shows.

## What to do

Hide the button on a row that is `uncounted` and not `new`, in `FileRow` (`web/src/components/thread/thread-panel.tsx:589`, the button at `:624-640`). Keep the empty slot of the same size, as a deleted row does, so the row does not shift.

A new file that is uncounted because it is large can still open, so it keeps the button.

One case breaks this rule. An untracked file that the index lost (`git rm --cached`) has no `new` mark (`runner/thread/changes.ts:886-888`). Over 8MB, it is uncounted, and it can open. The protocol has no field that tells it from a row in a closed folder. Pick one in the pull request: accept a hidden button for that case, or use the new mark of thread screens issue 22 for a row in a closed folder.

## Acceptance check

- In the shell, an uncounted row in a closed folder shows no button on hover, and its counts column stays in place.
- A new uncounted file over 8MB still shows the button.

## Tests

No new test file. The check is the hidden Electron check (`bun run test:desktop`) and one screenshot before and after in the pull request.

## Dependencies

PR 826 (merged) added the uncounted row for a folder that the runner cannot search. If thread screens issue 22 lands first, hide the button by its new mark. Open PR 850 hides the button on an unreadable row in the same `file.isDeleted` check of `FileRow`. The one that lands second rebases on the other.

<!--
Sources of each fact:
- The button shows on an uncounted row in a closed folder, and that file cannot open: read by the PR 826 re-check (thread-panel.tsx:624 on PR 826 head 2b6675bb).
- The button shows for each row that is not deleted, and a deleted row keeps an empty size-6 slot: read, web/src/components/thread/thread-panel.tsx:624-640 on origin/main 16bfeec55.
- A row in a blocked folder stays uncounted with no deleted mark after PR 826: read, runner/thread/changes.ts:1031-1065 (uncountUnsearchable) on origin/main 16bfeec55, and measured by the PR 826 writer in the real Changes panel ("f.txt · sub · not counted").
- A new uncounted file over 8MB can open: read, the uncounted doc at chat/protocol/session.ts:480-481 on origin/main 16bfeec55 says a new text file over 8MB. That it opens in the editor is not measured.
- The button comes from desktop shell issue 17: read, the "Open in" comment at web/src/components/thread/thread-panel.tsx:592-594 on origin/main 16bfeec55.
- An index-lost untracked file has no new mark and is counted as a fresh row, so over 8MB it is uncounted: read, runner/thread/changes.ts:880-891 and :832-835 on origin/main 16bfeec55. That such a file opens in the editor: not measured.
-->
