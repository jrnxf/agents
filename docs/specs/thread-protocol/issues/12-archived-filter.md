# Archived threads leave the list

Status: built in PR 554.

Wave 5. Spec: [thread protocol](../spec.md), sections 5.8 and 5.21, and the owner's picks of 2026-12-21, second round (protocol question 7.9).

## What

1. The protocol: a parser of the `archived` parameter in `chat/protocol/thread.ts`. It takes `exclude` (the default) or `only`. Another value answers 400 `query_invalid`, a new code of the error table (spec section 5.11).
2. The thread list of the runner (`runner/core/list.ts`):
   - `summaries(filter)`: with no cursor, the page gives only the threads that match.
   - `follow(cursor, filter)`: with no cursor, the stream starts with only the threads that match. After a cursor, it gives each change of each thread, archived or not. The reader drops a summary that does not match its value.
3. The server (`runner/server/server.ts`): `GET /v1/threads` and `GET /v1/threads/events` read `archived` and pass it to the list.
4. The app:
   - `readThreads` and the follow of `/v1/threads/events` in `chat/client/threads/wire.ts` pass the value.
   - The store (`chat/client/threads/store.ts`) follows the default stream. It drops a summary with `archived: true` from the list.
   - The Archived view (`web/src/components/archived-view.tsx`) reads `archived=only` while it is open, and follows that stream. `archivedThreads` in `chat/client/threads/join.ts` reads that list, not the default list.
   - A thread that the owner archives leaves the list at once. A thread that the owner takes out of the archive comes back to the list from the next frame.
5. The runner tests in `runner/server/server.test.ts` and the list tests cover each value, with and without a cursor.

## Why

The owner picked "not by default" (spec section 6, protocol question 7.9). Today the list sends each archived thread, and each app filters them out. Over time the archived threads are most of the list, and the phone pays for each one. Codex and the Claude Code desktop app leave archived threads out of the list and give them in a view of their own.

Each change goes out after a cursor, not only the archive change. The list keeps only the last change of each thread. When an archived thread changes again, its archive change is gone. A stream that sent only the archive change would leave the thread in the list of a reader that was away.

## Acceptance check

- `GET /v1/threads` leaves out archived threads. `GET /v1/threads?archived=only` gives only them (spec section 5.24, item 7).
- `GET /v1/threads?archived=all` answers 400 `query_invalid`.
- A reader with a cursor gets the `thread` frame of an archive, and drops the thread. A reader with a cursor gets the frame of an unarchive, and shows the thread.
- A reader away for an archive and a later change of the same thread drops the thread when it comes back.
- The Archived view lists the archived threads, and the sidebar does not.
- The tools of a thread with `scope: all` (`runner/tools/read.ts`) still list archived threads.
- `bun preflight` passes.

## Tests

1. "an archived thread comes back in the list after a reload"
2. "a thread archived while the app slept stays in its list"
3. "a thread taken out of the archive does not come back to the list"

## Files

Changed: `chat/protocol/thread.ts`, `runner/core/list.ts`, `runner/server/server.ts`, `runner/server/server.test.ts`, `chat/client/threads/wire.ts`, `chat/client/threads/store.ts`, `chat/client/threads/join.ts`, `web/src/components/archived-view.tsx`.

## Dependencies

Inside this spec: none. Issue 14 takes the same parser for the search.

Across specs:

- The hub copy spec: its list takes `archived` (hub copy issue 05). That is a change to an issue that is not built yet.
- The desktop shell spec, section 5.17: the Archived view.

## What it does not do

- A third value that gives both. No reader needs one today. A later issue can add `all` (rule 7).
- A change to the tools of a thread. They read the core, not this path.
