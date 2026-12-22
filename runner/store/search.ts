// The query of the log search (thread protocol 5.22). The store writes a row
// of `search_rows` for each entry that has text to find (`searchText` and
// `titleText` of `chat/protocol`), in the transaction of the entry. The FTS5
// table `search_index` indexes that text with the trigram tokenizer
// (./migrate.ts).
import {
  SEARCH_THREADS_MAX,
  snippetOf,
  type SearchAnswer,
  type SearchQuery,
} from "@jrnxf/agents/chat/protocol"
import { sql } from "drizzle-orm"

import { run } from "./run"

import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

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
 * filter reads the `threads` table.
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
    orm.all<{ thread: string; seq: number; text: string }>(sql`
      SELECT thread, seq, text FROM (
        SELECT thread, seq, text, rank, row_number() OVER (
          PARTITION BY thread ORDER BY rank, seq DESC
        ) AS place
        FROM (
          SELECT search_rows.thread, search_rows.seq, search_rows.text,
            bm25(search_index) AS rank
          FROM search_index
          JOIN search_rows ON search_rows.id = search_index.rowid
          JOIN threads ON threads.id = search_rows.thread
          WHERE search_index MATCH ${matchText(query.q)}
            AND threads.archived = ${archived}
        )
      )
      WHERE place = 1
      ORDER BY rank, seq DESC
      LIMIT ${SEARCH_THREADS_MAX + 1}
    `),
  )
  return {
    hits: rows.slice(0, SEARCH_THREADS_MAX).map((row) => ({
      thread: row.thread,
      seq: row.seq,
      snippet: snippetOf(row.text, query.q),
    })),
    more: rows.length > SEARCH_THREADS_MAX,
  }
}
