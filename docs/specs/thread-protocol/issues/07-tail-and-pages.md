# The tail read and the history pages

Status: built in PR 550.

Wave 5. Spec: [thread protocol](../spec.md), sections 5.4, 5.13 and 5.14, and the owner's picks of 2026-12-21, second round (protocol question 7.3).

## What

1. The protocol additions, in `chat/protocol/`:
   - The `gap` frame of the thread stream: `{ type: "gap", before, turns }`, with no `id:`. It joins the session frames in `chat/protocol/stream.ts`.
   - The query of a page: `before`, a cursor, and `turns`, 1 to 20, and 5 when left out. Another value of `turns` answers 400 `query_invalid` (spec section 5.11).
   - The answer of a page: `{ entries, before, turns }`. `entries` are in the shape of `entrySchema`. `before` is a cursor or null.
   - The parser of `tail`: a whole number from 0. Another value answers 400 `query_invalid`.
   - `turnStarts(entries)`, in a new file `chat/protocol/history.ts`: a pure function that gives the `seq` of the first entry of each `turn` id, in `seq` order. The runner, the hub copy and the tests all call it.
   - `PAGE_MAX_BYTES = 1_000_000`, the size of a batch of the line (`MAX_BATCH_BYTES` in `chat/protocol/line.ts`).
2. The runner store (`runner/store/store.ts`):
   - `turnStarts(thread, before, n)`: the `seq` of the last `n` turn starts before a `seq`, and the count of turn starts before the first of them. The `entries` table has a `turn` column already. The next schema version in `runner/store/migrate.ts` adds an index on `(thread, turn, seq)`.
   - `page(thread, from, to)`: the entries of a range of `seq`, in order. The byte stop of spec section 5.14 cuts it at a turn start.
3. The tail read, in `runner/thread/follow.ts` and `runner/server/server.ts`:
   - `GET /v1/threads/:thread/events?tail=<n>`. The stream sends `gap`, then each entry from the start of the turn `n` turns before the last one, then `live`.
   - No `gap` when the tail reaches `seq` 1.
   - A cursor (`after=` or `Last-Event-ID`) wins over `tail`. Then the stream sends no `gap`.
   - After a `reset`, the stream sends the tail of the new log, with its own `gap`.
4. `GET /v1/threads/:thread/history?before=<cursor>&turns=<n>` in `runner/server/server.ts`. A page is a range of `seq` with no hole, from the start of the turn `n` turns back to the cursor. It stops at a turn start once it passes 1,000,000 bytes, and always holds at least one turn start. A cursor inside a turn gives the rest of that turn first, and that rest counts as one of the `n` turns. A cursor of another log answers 400 `cursor_invalid`.
5. The app:
   - The source of a thread (`web/src/api/protocol-client.ts`) opens the thread view with `tail=1`: the last 2 turns.
   - The log of the thread view (`chat/client/thread-log.ts`) keeps the `before` of the `gap`. It puts the entries of a page before the entries that it holds, in `seq` order, and keeps a late entry of an older turn under its turn.
   - The thread view (`web/src/components/thread/thread-view.tsx`) loads the next page of 5 turns when the owner scrolls to the top. The page shows skeleton turns in the shape of a turn while it loads, and no "Loading" text. The scroll stays on the turn that the owner looked at: no jump when the page lands.
   - With no `gap`, the view holds the whole log, as today. The tail streams of the waiting rows keep `tail=0` (`chat/client/threads/tails.ts`).
6. The fake source (`web/src/api/fake-source/thread.ts`) serves `tail=` and the history path from its log in memory, so the browser tests run on it.
7. Fixtures in `tests/fixtures/protocol/`: `gap` frames and page answers, valid and invalid.

## Why

The owner picked whole turns (spec section 6, protocol question 7.3). Today the runner sends the whole log on each stream. A thread is 2.5 MB at the 90th percentile and 35 MB at most (spec section 5.12). The last turn is 1.6% of a long thread at the median. The view, the fold and the owner label all work by turn, so a page of whole turns never cuts a turn in half. Codex pages by turn, and T3 Code pages a window of turn items.

## Acceptance check

- A thread of 30 turns opens on the Mac with `tail=1`: the stream sends `gap`, the last two turns and `live`. A test of the thread log (`chat/client/thread-log.ts`) on the fake source loads the pages back to `seq` 1, and its turns equal the turns of the whole log (spec section 5.24, item 1).
- One browser test: when a page lands, the scroll stays on the turn that the owner looked at. Its score is 65 of 100. A jump is a flaw that the owner sees on each long thread, and only a real layout shows a scroll position. The test of the thread log cannot see it.
- A tail stream that drops continues from its cursor and sends no second `gap` (spec section 5.24, item 2).
- A stopped turn whose `result` comes after the start of the next turn shows under its own turn, after the page of that turn loads.
- A turn of 3 MB comes whole in the tail. A page of 5 turns of 400 KB each stops after the third turn.
- A source with no tail read gives the whole log, and the view shows it as today.
- `bun preflight` passes.

## Tests

1. "a page cuts a turn in half"
2. "a late result of a stopped turn shows under the wrong turn"
3. "a tail stream that drops starts again from the tail"
4. "the history page answers 500 for a cursor of an old log"

## Files

New: `chat/protocol/history.ts`. Changed: `chat/protocol/stream.ts`, `chat/protocol/schema.ts`, `chat/protocol/index.ts`, `runner/store/migrate.ts`, `runner/store/store.ts`, `runner/store/store.test.ts`, `runner/thread/follow.ts`, `runner/core/core.ts`, `runner/server/server.ts`, `runner/server/server.test.ts`, `chat/client/thread-log.ts`, a test of the thread log, `web/src/api/protocol-client.ts`, `web/src/components/thread/thread-view.tsx`, `web/src/api/fake-source/thread.ts`, a browser test of the scroll, and the fixtures in `tests/fixtures/protocol/`.

## Dependencies

Inside this spec: none.

Across specs:

- The hub copy spec serves the tail and the pages from its copy, through its index of turn starts (its section 5.5). It calls `turnStarts` of this issue.
- The desktop shell spec (its section 5.24) and the thread screens spec (its section 5.14) close their gap of the tail read when this issue lands.

## What it does not do

- A page forward from a cursor. `after=` on the stream does that already.
- A drop of old pages from memory while the view is open.
- A tail of the list of threads. The list has its own pages (spec section 5.8).
