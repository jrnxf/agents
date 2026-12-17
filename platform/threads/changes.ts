// The writes of a thread in the service: a snooze, its end and a settle
// (needs-you sidebar, spec 4.4). Each write tells the listeners here once,
// and the live stream of /api/events sends a `thread` frame, so each open
// tab reads the sidebar again. Only the service writes these, so the
// listeners live in its process.

type Listener = (chain: string) => void

const listeners = new Set<Listener>()

/** Tells each listener of one write. A listener that throws stops no other. */
export function publishThreadChange(chain: string): void {
  for (const listener of listeners) {
    try {
      listener(chain)
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      console.error(`A thread change listener failed: ${text}`)
    }
  }
}

/** Listens to the writes until the returned function runs. */
export function subscribeThreadChanges(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
