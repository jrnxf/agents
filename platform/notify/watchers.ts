// The run pages that the owner has in view. A push about a run that the owner
// already looks at only covers the page (a phone banner over the run header),
// so the channel skips it.
//
// The check is on the service, not in the service worker. WebKit revokes a
// push subscription whose push event shows no notification, so the worker
// must show every push that arrives.
//
// A page reports its run while it is visible and focused, and again each
// `watchBeatMs`. A report holds for `watchTtlMs`, so a page that goes away
// with no word stops counting by itself. The list is in memory: after a
// restart, the next beat of each page reports again.

import { runIdOfUrl } from "./urls"

import type { NotificationChannel } from "./channel"

/** How often a page that shows a run reports it. The web app uses this. */
export const watchBeatMs = 15_000
/** How long a report holds: two beats and some room for a slow network. */
export const watchTtlMs = 40_000
/** The most pages that the list keeps. The oldest report goes first. */
const maxClients = 200

export type RunWatchers = {
  /** The run that a page shows in view now, or null when it shows none. */
  report(client: string, runId: string | null): void
  /** True while a page reports this run in view. */
  watched(runId: string): boolean
}

export function createRunWatchers(now: () => number = Date.now): RunWatchers {
  const seen = new Map<string, { runId: string; until: number }>()
  return {
    report(client, runId) {
      seen.delete(client)
      if (runId === null) return
      seen.set(client, { runId, until: now() + watchTtlMs })
      if (seen.size > maxClients) {
        const oldest = seen.keys().next().value
        if (oldest !== undefined) seen.delete(oldest)
      }
    },
    watched(runId) {
      const at = now()
      for (const [client, entry] of seen) {
        if (entry.until <= at) seen.delete(client)
        else if (entry.runId === runId) return true
      }
      return false
    },
  }
}

/**
 * The channel, with no push about a run that a page has in view. Any other
 * push, and a push with no run in its URL, goes on.
 */
export function quietWhileWatched(
  channel: NotificationChannel,
  watchers: RunWatchers,
  log: (line: string) => void,
): NotificationChannel {
  return {
    name: channel.name,
    async send(notification) {
      const runId = runIdOfUrl(notification.url)
      if (runId !== null && watchers.watched(runId)) {
        log(
          `A ${channel.name} notification was not sent: the run is in view. ${notification.title}`,
        )
        return
      }
      await channel.send(notification)
    },
  }
}
