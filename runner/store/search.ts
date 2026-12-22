// The query of the log search (thread protocol 5.22). The FTS5 table
// `search_index` (./migrate.ts) indexes the text of each entry that has text
// to find (`searchText` and `titleText` of `chat/protocol`) with the trigram
// tokenizer. It is contentless: the text lives only in `entries`, and the
// rowid names the thread and the entry (`searchRowid`). The store writes the
// rows in the transaction of the entry.
import {
  SEARCH_THREADS_MAX,
  searchText,
  snippetOf,
  titleText,
  type SearchAnswer,
  type SearchHit,
  type SearchQuery,
} from "@jrnxf/agents/chat/protocol"
import { sql } from "drizzle-orm"

import { run } from "./run"

import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/**
 * The rowid of an entry in the index: the key of its thread in
 * `search_threads` above, and the `seq` in the low 32 bits.
 */
export function searchRowid(key: number, seq: number): bigint {
  return (BigInt(key) << 32n) | BigInt(seq)
}

/**
 * The words of the owner as one FTS5 string, so a quote mark, a `NEAR(`
 * or another operator is text: a double quote inside it doubles.
 */
export function matchText(q: string): string {
  return `"${q.replaceAll('"', '""')}"`
}

/**
 * The threads whose text matches, best first by `bm25`, with the best entry
 * of each. At most 50 threads, and `more` when more match. The archived
 * filter reads the `threads` table. The snippet reads the text of each hit
 * from `entries`.
 */
export function searchLog(
  orm: BunSQLiteDatabase,
  query: SearchQuery,
): SearchAnswer {
  const archived = query.archived === "only" ? 1 : 0
  // Drizzle has no builder for an FTS5 `MATCH` or `bm25()`, so the query
  // is one `sql` template, with each value a bound parameter. A window
  // keeps the best row of each thread: the best rank, then the latest entry.
  const rows = run(() =>
    orm.all<{ thread: string; seq: number; body: string }>(sql`
      SELECT best.thread, best.seq, entries.body FROM (
        SELECT thread, seq, rank FROM (
          SELECT thread, seq, rank, row_number() OVER (
            PARTITION BY thread ORDER BY rank, seq DESC
          ) AS place
          FROM (
            SELECT search_threads.thread,
              search_index.rowid & 4294967295 AS seq,
              bm25(search_index) AS rank
            FROM search_index
            JOIN search_threads ON search_threads.id = search_index.rowid >> 32
            JOIN threads ON threads.id = search_threads.thread
            WHERE search_index MATCH ${matchText(query.q)}
              AND threads.archived = ${archived}
          )
        )
        WHERE place = 1
        ORDER BY rank, seq DESC
        LIMIT ${SEARCH_THREADS_MAX + 1}
      ) AS best
      JOIN entries ON entries.thread = best.thread AND entries.seq = best.seq
      ORDER BY best.rank, best.seq DESC
    `),
  )
  const hits: SearchHit[] = []
  for (const row of rows.slice(0, SEARCH_THREADS_MAX)) {
    const { event } = JSON.parse(row.body) as {
      event: { type: string; [key: string]: unknown }
    }
    const text = searchText(event) ?? titleText(event)
    if (text === undefined) continue
    hits.push({
      thread: row.thread,
      seq: row.seq,
      snippet: snippetOf(text, query.q),
    })
  }
  return { hits, more: rows.length > SEARCH_THREADS_MAX }
}
