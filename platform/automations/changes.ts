// The changes of the automations list: a save, a pause, a delete, a change of
// the settings, and a run that starts or ends. Each write tells the listeners
// here after its commit, and the live stream of /api/events sends an
// `automations` frame, so each open app reads the list again. Only the
// service writes automations, so the listeners live in its process.

type Listener = () => void

const listeners = new Set<Listener>()

/** Tells each listener of one write. A listener that throws stops no other. */
export function publishAutomationChange(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      console.error(`An automation change listener failed: ${text}`)
    }
  }
}

/** Listens to the writes until the returned function runs. */
export function subscribeAutomationChanges(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
