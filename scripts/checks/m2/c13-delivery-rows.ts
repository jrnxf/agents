// Check C13 (M2 spec, risk W4): how the table of delivery ids grows, and
// what a claim costs when the table is large.
//
//   1. Bytes on disk for each row, with its index, at 200 000 rows.
//   2. Time of one claim (platform/db/triggers.ts, claimDelivery) on an
//      empty table and at 200 000 rows.
//   3. Bytes of one run row with a webhook body of 18 KB as its input, which
//      is what the same delivery adds to the `runs` table.
//
// Usage: bun run scripts/checks/m2/c13-delivery-rows.ts
//
// It starts a throwaway Postgres cluster (platform/testing/postgres.ts), so it
// needs the PostgreSQL 17 binaries on PATH or in PG_BIN. It needs no network,
// no credential and no owner input.

import { randomUUID } from "node:crypto"

import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { claimDelivery } from "@/platform/db/triggers"
import { startPostgres } from "@/platform/testing/postgres"

const agentId = "event-watcher"
const rows = 200_000

async function relationBytes(db: Db, table: string): Promise<number> {
  const result = await db.query<{ bytes: string }>(
    "SELECT pg_total_relation_size($1::regclass) AS bytes",
    [table]
  )
  return Number(result[0]?.bytes)
}

async function claimMs(db: Db, rounds: number): Promise<number> {
  const started = performance.now()
  for (let index = 0; index < rounds; index++) {
    await claimDelivery(db, agentId, randomUUID())
  }
  return Number(((performance.now() - started) / rounds).toFixed(3))
}

const postgres = await startPostgres()
await migrate(postgres.url)
const db = createDb(postgres.url)

try {
  const emptyClaimMs = await claimMs(db, 500)
  await db.query("TRUNCATE webhook_deliveries")
  const emptyBytes = await relationBytes(db, "webhook_deliveries")

  // GitHub delivery ids are GUIDs (the webhook docs), so the rows hold one.
  await db.query(
    `INSERT INTO webhook_deliveries (agent_id, delivery_id)
     SELECT $1, gen_random_uuid()::text FROM generate_series(1, $2)`,
    [agentId, rows]
  )
  await db.query("VACUUM ANALYZE webhook_deliveries")
  const fullBytes = await relationBytes(db, "webhook_deliveries")
  const fullClaimMs = await claimMs(db, 500)

  // One run row with a body of 18 KB, the size that C12 measured for a
  // `workflow_run` event. Random text, so Postgres cannot compress it away.
  const runsBefore = await relationBytes(db, "runs")
  const columns = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
     WHERE table_name = 'runs' AND column_name = 'input'`
  )
  let runRowBytes: number | string = "the runs table has no input column"
  if (columns.length > 0) {
    const text = await db.query<{ size: string }>(
      `SELECT pg_column_size(to_jsonb(string_agg(md5(random()::text), '')))
         AS size
       FROM generate_series(1, 563)`
    )
    runRowBytes = Number(text[0]?.size)
  }

  console.log(
    JSON.stringify(
      {
        rows,
        bytesForEachRow: Math.round((fullBytes - emptyBytes) / rows),
        tableMiBAtAMillionRows: Number(
          ((((fullBytes - emptyBytes) / rows) * 1_000_000) / 1024 ** 2).toFixed(
            1
          )
        ),
        claimMsOnEmptyTable: emptyClaimMs,
        claimMsAt200000Rows: fullClaimMs,
        bytesOfAnInputOf18KB: runRowBytes,
        runsTableBytesNow: runsBefore,
      },
      null,
      2
    )
  )
} finally {
  await db.close()
  await postgres.stop()
}
