// One Postgres LISTEN connection that comes back after a loss. A change that
// another process makes (a command line on the host) sends a NOTIFY in its
// transaction, so the note goes out on the commit and never on a rollback.
// The service hears it here.

import { Client } from "pg"

export type ChannelListener = {
  /** Ends the connection. A stop during a reconnect also ends the retry. */
  stop: () => Promise<void>
}

/**
 * Listens on one channel. A lost connection comes back after `retryMs`. The
 * notes sent while it was gone are lost, so each connect calls `onConnect`,
 * with `first` true on the first one, and the caller reads its state again.
 */
export function listenChannel(
  databaseUrl: string,
  options: {
    channel: string
    /** The `application_name` of the connection. */
    applicationName: string
    /** The name in the log, such as "ticket change". */
    label: string
    onNote: (payload: string) => void
    onConnect: (first: boolean) => void
    retryMs?: number
    log?: (message: string) => void
  },
): ChannelListener {
  const { channel, label } = options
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
      application_name: options.applicationName,
    })
    client = next
    // Log the message only: the error text of some drivers can include the
    // connection string.
    next.on("error", (error) => {
      log(`The ${label} listener lost its connection: ${error.message}`)
    })
    next.on("end", () => {
      if (client !== next) return
      client = null
      retry()
    })
    next.on("notification", (note) => {
      if (note.channel === channel) options.onNote(note.payload ?? "")
    })
    try {
      await next.connect()
      // LISTEN takes a name, not a parameter, and must run on this client.
      // oxlint-disable-next-line agents/no-raw-sql -- no Drizzle form
      await next.query(`LISTEN ${channel}`)
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      log(`The ${label} listener could not connect: ${text}`)
      if (client === next) client = null
      retry()
      await next.end().catch(() => undefined)
      return
    }
    if (stopped) {
      await next.end().catch(() => undefined)
      return
    }
    options.onConnect(!connected)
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
