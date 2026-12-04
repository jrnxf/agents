// The changes of the ticket loop, in the service (ticket loop spec 5.1).
// Each write of a list, a claim or a card sends one Postgres note on its
// commit, from any process (platform/db/ticket-changes.ts). The service hears
// it and tells the listeners here once. The live stream of /api/events sends
// each change on, so the console reads the tickets again. A change holds no
// ticket text.

/** What changed. */
export type TicketChangeKind = "list" | "claim" | "card"

type Listener = (kind: TicketChangeKind) => void

const listeners = new Set<Listener>()

/** Tells each listener of one change. A listener that throws stops no other. */
export function publishTicketChange(kind: TicketChangeKind): void {
  for (const listener of listeners) {
    try {
      listener(kind)
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      console.error(`A ticket change listener failed: ${text}`)
    }
  }
}

/** Listens to the changes until the returned function runs. */
export function subscribeTicketChanges(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
