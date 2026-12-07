import { watchBeatMs } from "@platform/notify/watchers"
// Tells the service which run this page has in view, so no push about that
// run covers the page. The page counts as in view while it is visible and
// focused. The service forgets a report after a while, so a page that dies
// with no word stops counting by itself.
import * as React from "react"

import type { PushWatchingRequest } from "@platform/http/api-types"

// One id for each page load: each tab is its own client.
const client = crypto.randomUUID()

function report(runId: string | null): void {
  const body: PushWatchingRequest = { client, runId }
  // keepalive lets the last report out while the page goes to the background.
  void fetch("/api/push/watching", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => {
    // A lost report only lets one push through, or holds one back until the
    // report runs out.
  })
}

export function useWatchRun(runId: string): void {
  React.useEffect(() => {
    let beat: ReturnType<typeof setInterval> | undefined
    let watching = false
    // At pagehide the page can still say visible, so it counts as gone.
    const update = (event?: Event) => {
      const inView =
        event?.type !== "pagehide" &&
        document.visibilityState === "visible" &&
        document.hasFocus()
      if (inView === watching) return
      watching = inView
      clearInterval(beat)
      if (inView) {
        report(runId)
        beat = setInterval(() => report(runId), watchBeatMs)
      } else {
        report(null)
      }
    }
    update()
    const events = ["focus", "blur", "pagehide", "pageshow"] as const
    for (const name of events) window.addEventListener(name, update)
    document.addEventListener("visibilitychange", update)
    return () => {
      for (const name of events) window.removeEventListener(name, update)
      document.removeEventListener("visibilitychange", update)
      clearInterval(beat)
      if (watching) report(null)
    }
  }, [runId])
}
