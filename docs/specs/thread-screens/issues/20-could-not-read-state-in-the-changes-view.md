# A "could not read" state in the changes view

Status: open. Found in the security re-check of PR 826 (fix round 1). It is on main too: `readOnce` still keeps the last list with no sign of the error.

Spec: [the screens of a thread](../spec.md), section 5.7, the Changes part of the thread panel. The field is in [the thread protocol](../../thread-protocol/spec.md), section 5.3, "The changes of the place".

## What happens

When a read of the changes throws after a successful read, the runner keeps the last list and sends no sign of the error (`readOnce`, `runner/thread/changes.ts:1331-1338`). The owner then sees an old list as if it were current.

An agent can cause this on purpose:

1. Commit a change.
2. Put a FIFO in place of a tracked file.
3. `git diff --numstat` then fails with "cannot hash a.txt", and the read throws "git diff ended with code 128."
4. The owner sees the list from before the commit.

PR 826 (merged) closes this one path: it counts a path that is not a regular file or a link as blocked (`unreadable`, `runner/thread/changes.ts:990-1029`), so the read no longer throws for a FIFO. Any other error in a read still leaves the old list on screen with no sign.

A first read that fails keeps `"reading"`. After 15s the panel shows "Couldn’t read changes yet. Retrying…" (`PendingChanges`, `web/src/components/thread/thread-panel.tsx:682-697`). A refusal that will not clear still shows "Retrying", and the text does not say why.

## Why

The changes view is how the owner sees what a push will send. A list that goes stale with no mark can hide a change from the owner before a push.

## What to do

1. Add a form of the `changes` field for a failed read after a successful one, in the protocol spec, section 5.3, and in `chat/protocol/session.ts`. It keeps the last lists and adds an error mark, so the panel can show both.
2. In `readOnce` (`runner/thread/changes.ts:1324`), send that form when a read throws. Keep the timeout backoff as it is.
3. In the thread panel, show a short line above the list, such as "Could not read the changes. The list may be old." Keep the rows in place, with no layout shift. The next successful read clears it.
4. Say in the pull request what comparable products show when a git read fails, or say that no data exists.

`chat/protocol/` was on the stop list of build 3. A change there needs the owner's grant.

## Acceptance check

- A read that throws after a successful read shows the "could not read" line, and the old rows stay.
- The next successful read removes the line.
- A failed first read keeps `"reading"`, as the spec says today.
- A first read that fails with a refusal that will not clear shows a text that names the cause, not "Retrying".

## Tests

One runner test, bug name "a read that throws keeps the old list with no sign of the error". It makes a read throw after a good read, and checks that the sent frame carries the error mark.

## Dependencies

None. PR 826 (merged) added the lstat check in `unreadable()` and the commit diff of the branch view in the same reader. Thread protocol issue 22 changes the same file.

<!--
Sources of each fact:
- readOnce keeps the last list with no sign of the error: read, runner/thread/changes.ts:1331-1338 on origin/main 16bfeec55 ("Keep the last list, or "reading" until the first successful read."). The re-check cited :1307-1313 on PR 826 head 2b6675bb.
- The FIFO path: measured by the PR 826 re-check ("cannot hash a.txt", "git diff ended with code 128."). The commit-then-FIFO attack is the reviewer's described path (read).
- On main too: the PR 826 re-check said so before PR 826. After PR 826, the catch block still returns with no sign: read, runner/thread/changes.ts:1331-1338 on origin/main 16bfeec55.
- PR 826 counts a non-regular file (not a link) as blocked: read, runner/thread/changes.ts:990-996 (doc comment of unreadable) on origin/main 16bfeec55, and measured by the round 3 writer (mutation: lstat removed gives 1 fail).
- The changes field forms ("reading", object, left out) and "A failed first read keeps reading": read, docs/specs/thread-protocol/spec.md:141-149 on origin/main 16bfeec55.
- chat/protocol on the stop list: read, the coordinator's note on the re-check verdict.
- A failed first read shows "Couldn’t read changes yet. Retrying…" after 15s: read, web/src/components/thread/thread-panel.tsx:682-697 on origin/main 16bfeec55.
-->
