# A search of log text

Status: not built.

Wave 6. Spec: [thread protocol](../spec.md), section 5.22. Reversible: a new path, and the index is a cache that the runner can drop and build again.

## What

1. The protocol, in a new file `chat/protocol/search.ts`:
   - The query: `q`, 3 to 200 characters, and `archived`, with the parser of issue 12. A `q` of another length answers 400 `query_invalid`. There is no cursor (spec section 5.22).
   - The answer: `{ hits, more }`. A hit is `{ thread, seq, snippet }`. `snippet` is at most 240 characters. `more` is true when more than 50 threads match.
2. The index of the runner store:
   - An FTS5 table with the trigram tokenizer, in the next schema version of `runner/store/migrate.ts`. A row is `(thread, seq, text)`.
   - The text is that of `user.message`, of `step.end`, of `question` and of the title. Tool output is not in it.
   - The store (`runner/store/store.ts`) adds the rows of an entry in the same transaction as the entry. A title change replaces the row of the title.
   - The migration fills the table from the entries that the store holds already.
   - A `thread.delete` removes the rows of its thread.
3. The query. The store quotes the words of the owner as one FTS5 string, so a quote mark or an operator in `q` is text. It ranks with `bm25`, keeps the best hit of each thread, and gives at most 50 threads. It filters by `archived` on the `threads` table. The runner cuts the snippet of 240 characters around the match itself. Drizzle cannot write a `MATCH` query, so the query carries `oxlint-disable-next-line agents/no-raw-sql -- <reason>`.
4. `GET /v1/search` in `runner/server/server.ts`.
5. The palette:
   - `chat/client/threads/wire.ts` calls the path. A source that answers `path_unknown` gets only the search of the summaries, as today (`chat/client/threads/search.ts`).
   - The palette (`web/src/components/palette-view.ts`, `web/src/components/palette.tsx`) shows a group of text hits after the summary hits. A hit opens its thread at its `seq`.
   - With `more`, the group ends with "Refine your search".
   - While the search runs, the group shows skeleton rows in the shape of a hit. It shows no "Loading" text.

## Why

Today the palette searches only the title and the facts of the summary. The owner cannot find a thread by what was said in it. T3 Code and Codex search the text on the server and give a snippet. OpenCode has an FTS search of messages (spec section 5.12).

The trigram tokenizer matches a part of a word, as in a file name or a branch name. It matches no text with fewer than 3 characters ([SQLite FTS5](https://www.sqlite.org/fts5.html)), so `q` starts at 3.

## Acceptance check

- A runner test appends messages to three threads. A search for a part of a word in one of them gives that thread, with the `seq` and a snippet around the match.
- A search for `"` or `NEAR(` answers 200 and treats it as text.
- A search after a `thread.delete` does not give the deleted thread.
- A search that 60 threads match gives 50 hits and `more: true`.
- A search with no `archived` leaves out archived threads. `archived=only` gives only them.
- After the migration, a search finds a message that the runner wrote before the index existed.
- The palette shows the text hits after the summary hits, and a hit opens the thread at its entry.
- `bun preflight` passes.

## Tests

1. "a query with a quote mark answers 500"
2. "a deleted thread shows in the search"
3. "a search hit opens an archived thread that the palette cannot show"
4. "a search finds no message that the runner wrote before the index existed"

## Files

New: `chat/protocol/search.ts`. Changed: `chat/protocol/index.ts`, `runner/store/migrate.ts`, `runner/store/schema.ts`, `runner/store/store.ts`, `runner/store/store.test.ts`, `runner/server/server.ts`, `chat/client/threads/wire.ts`, `web/src/components/palette-view.ts`, `web/src/components/palette.tsx`.

## Dependencies

Inside this spec: issue 12, for the parser of `archived` and `query_invalid`.

Across specs:

- The end of the "tools for threads" build. Its open issues edit `chat/protocol/` and `runner/server/server.ts`. This issue starts when that build ends.
- The hub copy spec: the search index of the hub. Until it lands, a search from the phone through the hub answers `path_unknown`, and the palette searches the summaries.
- The desktop shell spec, section 5.11: the palette.

## What it does not do

- A search of tool output.
- The index of the hub.
- A search with filters other than `archived`, such as by repository or by date.
