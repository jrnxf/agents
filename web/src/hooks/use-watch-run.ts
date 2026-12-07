// Tells the service which run this page has in view, with the push endpoint
// of this device, so no push about that run covers the page here. Another
// device still gets the push. The page counts as in view while it is visible
// and focused. The service forgets a report after a while, so a page that
// dies with no word stops counting by itself. A device with no push
// subscription gets no push, so it reports nothing.
import { watchBeatMs } from "@platform/notify/watchers"
import * as React from "react"

import type { PushWatchingRequest } from "@platform/http/api-types"

// One id for each page load. Its reports count up, so the service can drop
// one that arrives after a newer one.
const page = crypto.randomUUID()
let seq = 0

async function pushEndpoint(): Promise<string | null> {
  if (!("serviceWorker" in navigator)) return null
  const registration = await navigator.serviceWorker.getRegistration()
  const subscription = await registration?.pushManager.getSubscription()
  return subscription?.endpoint ?? null
}

function report(endpoint: string, runId: string | null): void {
  seq += 1
  const body: PushWatchingRequest = { endpoint, runId, seq, page }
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
    let endpoint: string | null = null
    let beat: ReturnType<typeof setInterval> | undefined
    let watching = false
    let gone = false
    // At pagehide the page can still say visible, so it counts as gone.
    const update = (event?: Event) => {
      if (endpoint === null) return
      const inView =
        event?.type !== "pagehide" &&
        document.visibilityState === "visible" &&
        document.hasFocus()
      if (inView === watching) return
      watching = inView
      clearInterval(beat)
      const device = endpoint
      if (inView) {
        report(device, runId)
        beat = setInterval(() => report(device, runId), watchBeatMs)
      } else {
        report(device, null)
      }
    }
    void pushEndpoint()
      .catch(() => null)
      .then((found) => {
        if (gone) return
        endpoint = found
        update()
      })
    // A page that opens with no focus event gets one more check at the first
    // touch.
    const events = ["focus", "blur", "pagehide", "pageshow", "pointerdown"]
    for (const name of events) window.addEventListener(name, update)
    document.addEventListener("visibilitychange", update)
    return () => {
      gone = true
      for (const name of events) window.removeEventListener(name, update)
      document.removeEventListener("visibilitychange", update)
      clearInterval(beat)
      if (watching && endpoint !== null) report(endpoint, null)
    }
  }, [runId])
}
