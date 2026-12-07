// The changes of the ticket loop across processes (ticket loop spec 5.1).
// Each write of a list, a claim or a card sends one Postgres NOTIFY in its
// own transaction, so the note goes out on the commit and never on a
// rollback. The CLI writes in its own process, so an in-process event alone
// would never reach the service. The service listens on one connection and
// hands each note to the live stream of /api/events.

import { sql } from "drizzle-orm"
import { Client, type PoolClient } from "pg"

import { run } from "./pool"
import { ormOf } from "./runs"

import type { TicketChangeKind } from "../tickets/changes"

const CHANNEL = "agents_ticket_changes"
const kinds: readonly TicketChangeKind[] = ["list", "claim", "card"]

/** Sends one change in the transaction of `client`. */
export async function notifyTicketChangeIn(
  client: PoolClient,
  kind: TicketChangeKind,
): Promise<void> {
  await run(ormOf(client).execute(sql`SELECT pg_notify(${CHANNEL}, ${kind})`))
}

export type TicketChangeListener = {
  /** Ends the connection. A stop during a reconnect also ends the retry. */
  stop: () => Promise<void>
}

/**
 * Listens to the changes of every process. A lost connection comes back after
 * `retryMs`. The notes sent while it was gone are lost, so a reconnect tells
 * `onChange` of a "list" change and the console reads all the tickets again.
 */
export function listenTicketChanges(
  databaseUrl: string,
  onChange: (kind: TicketChangeKind) => void,
  options: { retryMs?: number; log?: (message: string) => void } = {},
): TicketChangeListener {
  const retryMs = options.retryMs ?? 2_000
  const log = options.log ?? ((message: string) => console.error(message))
  let client: Client | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let connected = false

  const retry = () => {
    if (stopped || timer !== null) return
    timer = setTimeout(() => {
      timer = null
      void connect()
    }, retryMs)
  }

  const connect = async () => {
    const next = new Client({
      connectionString: databaseUrl,
      application_name: "agents-ticket-changes",
    })
    client = next
    // Log the message only: the error text of some drivers can include the
    // connection string.
    next.on("error", (error) => {
      log(`The ticket change listener lost its connection: ${error.message}`)
    })
    next.on("end", () => {
      if (client !== next) return
      client = null
      retry()
    })
    next.on("notification", (note) => {
      const kind = kinds.find((k) => k === note.payload)
      if (note.channel === CHANNEL && kind) onChange(kind)
    })
    try {
      await next.connect()
      // LISTEN takes a name, not a parameter, and must run on this client.
      // oxlint-disable-next-line agents/no-raw-sql -- no Drizzle form
      await next.query(`LISTEN ${CHANNEL}`)
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      log(`The ticket change listener could not connect: ${text}`)
      if (client === next) client = null
      retry()
      await next.end().catch(() => undefined)
      return
    }
    if (stopped) {
      await next.end().catch(() => undefined)
      return
    }
    if (connected) onChange("list")
    connected = true
  }

  void connect()
  return {
    stop: async () => {
      stopped = true
      if (timer !== null) clearTimeout(timer)
      timer = null
      await client?.end().catch(() => undefined)
      client = null
    },
  }
}
