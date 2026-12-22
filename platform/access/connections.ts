// The open connections of each credential (sign-in spec 5.10). Each stream
// of the hub joins this map under the id of the credential that opened it,
// and leaves it when it closes. A removal of the credential then closes each
// of them at once, so a lost phone does not keep reading until its stream
// ends. The line of a runner joins it too (the hub copy spec).
//
// One map for the service: the stream routes and the removal paths share it
// with no wiring, as the change notes of tickets and threads do. A credential
// id is a random uuid that never comes back, so the tests of many servers in
// one process cannot meet in it.

import { existingCredentialIds, listenCredentialRemovals } from "../db/access"

import type { ChannelListener } from "../db/listen"
import type { Db } from "../db/pool"

export type Connections = {
  /**
   * Adds one open connection of a credential. `close` ends it. Returns the
   * leave, which the connection calls when it closes. A credential that was
   * removed already closes the connection at once: its request can pass the
   * credential check just before the removal and join just after it.
   */
  join(credentialId: string, close: () => void): () => void
  /** Closes each open connection of a removed credential. */
  close(credentialId: string): void
  /** True when the credential has an open connection now. */
  isOpen(credentialId: string): boolean
  /** The credentials with an open connection now. */
  ids(): string[]
}

// The removed ids that the map keeps for a late join. A late join comes a
// few ms after its removal, so the newest ones are enough.
const removedLimit = 1000

export function createConnections(): Connections {
  const open = new Map<string, Set<() => void>>()
  const removed = new Set<string>()

  function remember(credentialId: string): void {
    removed.delete(credentialId)
    removed.add(credentialId)
    if (removed.size <= removedLimit) return
    const oldest = removed.values().next().value
    if (oldest !== undefined) removed.delete(oldest)
  }

  return {
    join(credentialId, close) {
      if (removed.has(credentialId)) {
        close()
        return () => undefined
      }
      const closers = open.get(credentialId) ?? new Set()
      open.set(credentialId, closers)
      // A function of its own, so one connection that joins twice leaves
      // twice.
      const entry = () => close()
      closers.add(entry)
      return () => {
        closers.delete(entry)
        if (closers.size === 0 && open.get(credentialId) === closers) {
          open.delete(credentialId)
        }
      }
    },
    close(credentialId) {
      remember(credentialId)
      const closers = open.get(credentialId)
      open.delete(credentialId)
      for (const close of closers ?? []) {
        try {
          close()
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error)
          console.error(
            `A connection of a removed credential failed to close: ${text}`,
          )
        }
      }
    },
    isOpen: (credentialId) => (open.get(credentialId)?.size ?? 0) > 0,
    ids: () => [...open.keys()],
  }
}

/** The open connections of this service. */
export const connections = createConnections()

/**
 * Closes the open connections of each credential that another process
 * removes, such as `agents devices remove` on the host. The removals before
 * its first connect, and in the gap of a lost connection, reach no note. So
 * each connect reads which credentials with an open connection still exist,
 * and closes the others. At a cold start no connection is open yet.
 */
export function watchCredentialRemovals(options: {
  databaseUrl: string
  db: Db
  map?: Connections
  retryMs?: number
  log?: (message: string) => void
}): ChannelListener {
  const map = options.map ?? connections
  const log = options.log ?? ((message: string) => console.error(message))
  return listenCredentialRemovals(options.databaseUrl, {
    onRemove: (id) => map.close(id),
    onConnect: () => {
      const ids = map.ids()
      existingCredentialIds(options.db, ids).then(
        (kept) => {
          for (const id of ids) if (!kept.has(id)) map.close(id)
        },
        (error: unknown) => {
          const text = error instanceof Error ? error.message : String(error)
          log(`The read of the removed credentials failed: ${text}`)
        },
      )
    },
    log,
    ...(options.retryMs === undefined ? {} : { retryMs: options.retryMs }),
  })
}
