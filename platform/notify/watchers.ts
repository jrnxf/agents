// The run pages that each device has in view. A push about a run that a
// device already shows only covers the page there (a phone banner over the
// run header), so the Web Push channel skips that device. Every other device
// still gets the push.
//
// The check is on the service, not in the service worker. WebKit revokes a
// push subscription whose push event shows no notification, so the worker
// must show every push that arrives.
//
// A page reports its run, with the push endpoint of its device, while it is
// visible and focused, and again each `watchBeatMs`. A report holds for
// `watchTtlMs`, so a page that goes away with no word stops counting by
// itself. The list is in memory: after a restart, the next beat of each page
// reports again.

/** How often a page that shows a run reports it. The web app uses this. */
export const watchBeatMs = 15_000
/** How long a report holds: two beats and some room for a slow network. */
export const watchTtlMs = 40_000
/** The most devices that the list keeps. The oldest report goes first. */
const maxDevices = 200

export type WatchReport = {
  /** The push endpoint of the device that shows the page. */
  endpoint: string
  /** The run in view, or null when the page shows none now. */
  runId: string | null
  /**
   * The order of the reports of one page. Two reports can arrive out of
   * order, and an older one must not undo a newer one.
   */
  seq: number
  /** The page load that sent it. Each page counts its own `seq`. */
  page: string
}

export type RunWatchers = {
  report(report: WatchReport): void
  /** True while the device of this endpoint reports this run in view. */
  watched(endpoint: string, runId: string): boolean
}

type Entry = { page: string; seq: number; runId: string | null; until: number }

export function createRunWatchers(now: () => number = Date.now): RunWatchers {
  const seen = new Map<string, Entry>()
  return {
    report({ endpoint, runId, seq, page }) {
      const last = seen.get(endpoint)
      if (last !== undefined && last.page === page && last.seq >= seq) return
      seen.delete(endpoint)
      seen.set(endpoint, { page, seq, runId, until: now() + watchTtlMs })
      if (seen.size > maxDevices) {
        const oldest = seen.keys().next().value
        if (oldest !== undefined) seen.delete(oldest)
      }
    },
    watched(endpoint, runId) {
      const entry = seen.get(endpoint)
      if (entry === undefined) return false
      if (entry.until <= now()) {
        seen.delete(endpoint)
        return false
      }
      return entry.runId === runId
    },
  }
}
