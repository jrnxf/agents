import {
  focusManager,
  QueryClient,
  QueryObserver,
  type QueryObserverResult,
} from "@tanstack/react-query"
import { expect, test } from "bun:test"

import { planLimitsQuery, readPlanLimitsAgain } from "./limits"
import { codexSignInLine, limitLine, planLimitsReadOf } from "./limits-view"

import type { PlanLimits, ProviderInfo } from "@jrnxf/agents/chat/protocol"

const now = Date.UTC(2030, 0, 1, 12, 0, 0)
const inMinutes = (minutes: number) => now / 1000 + minutes * 60

// The bug: "the composer warns about the limit of another provider" (more
// drivers issue 10, test 1). The runner keeps the windows of every provider
// of the Mac, so a Claude thread must not show the Codex 5h window, which
// does not stop it. The sentence is fixed by spec 5.8.
test("the composer warns only about the limit of the provider of the thread", () => {
  const limits: PlanLimits[] = [
    {
      provider: "codex",
      at: now / 1000,
      windows: [
        {
          window: "five_hour",
          label: "5h",
          utilization: 0.92,
          resetsAt: inMinutes(42),
          status: "allowed_warning",
        },
      ],
    },
    {
      provider: "claude",
      at: now / 1000,
      windows: [
        {
          window: "five_hour",
          label: "5h",
          utilization: 0.5,
          resetsAt: inMinutes(180),
          status: "allowed",
        },
      ],
    },
  ]

  expect(limitLine(limits, "claude", now)).toBeNull()
  expect(limitLine(limits, "codex", now)).toEqual({
    text: "Codex: 5h limit at 92%. Resets in 42m.",
    reached: false,
  })
  // The bug: "the composer still warns after the 5h window reset". The app
  // holds the last answer until the next read, so a window past its reset
  // time must give no line.
  expect(limitLine(limits, "codex", now + 43 * 60_000)).toBeNull()
})

// The bug: "the app tells a user with no Codex to sign in to Codex" (more
// drivers issue 10). Usage says "Sign in to Codex to see its limits." only
// for a Codex that is installed and signed out.
test("Usage asks to sign in only to a signed-out Codex", () => {
  const codex = (notReady: ProviderInfo["notReady"]): ProviderInfo[] => [
    {
      id: "codex",
      label: "Codex",
      kind: "codex",
      ready: false,
      notReady,
      models: [],
      defaultModel: "",
      modes: [],
      defaultMode: "",
    },
  ]

  expect(codexSignInLine(codex("signed_out"), [])).toBe(true)
  expect(codexSignInLine(codex("not_installed"), [])).toBe(false)
  // A runner before `notReady` does not say why, so the app asks nothing.
  expect(codexSignInLine(codex(undefined), [])).toBe(false)
})

// The bug: "the limits error line turns into a skeleton every 30s" (PR 609).
// In TanStack Query 5.108 a new read of a query with no data sets its status
// back to pending, so a read that went by `isError` showed the skeleton for
// each read of the interval and of the loader.
test("a failed limits read stays failed while the app reads again", async () => {
  const client = new QueryClient()
  const observer = new QueryObserver<readonly PlanLimits[]>(client, {
    queryKey: ["protocol", "limits"],
    queryFn: () => Promise.reject(new Error("The source answered 503.")),
    retry: false,
  })
  // The observer reads the query only while it has a listener.
  const keep = observer.subscribe(() => {})
  await until(observer, (result) => result.isError)
  expect(planLimitsReadOf(observer.getCurrentResult()).failed).toBe(true)

  const again = observer.refetch()
  const during = observer.getCurrentResult()
  expect(during.fetchStatus).toBe("fetching")
  expect(planLimitsReadOf(during)).toEqual({ limits: [], failed: true })

  await again
  keep()
  client.clear()
})

/** Waits for a result of the observer that is done, then unsubscribes. */
function until<T>(
  observer: QueryObserver<T>,
  done: (result: QueryObserverResult<T>) => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    if (done(observer.getCurrentResult())) {
      resolve()
      return
    }
    const unsubscribe = observer.subscribe((result) => {
      if (!done(result)) return
      unsubscribe()
      resolve()
    })
  })
}

// The bug: "the composer limit line stays empty for 30s after the runner
// comes back" (PR 609). The first read answered 503 and does not
// retry, so only the read of the shell fills the line. A window that shows
// reads at once. A hidden window reads when it shows, not before.
test("a read again waits while the window is hidden, and reads when it shows", async () => {
  const client = new QueryClient()
  // As the app: the provider of TanStack Query mounts the client, which then
  // hears when the window shows.
  client.mount()
  const limits: PlanLimits[] = [
    { provider: "claude", at: now / 1000, windows: [] },
  ]
  const later: PlanLimits[] = [
    { provider: "codex", at: now / 1000, windows: [] },
  ]
  let reads = 0
  const observer = new QueryObserver<readonly PlanLimits[]>(client, {
    queryKey: planLimitsQuery.queryKey,
    retry: false,
    queryFn: () => {
      reads += 1
      if (reads === 1) {
        return Promise.reject(new Error("The runner answered 503."))
      }
      return Promise.resolve(reads === 2 ? limits : later)
    },
  })
  const keep = observer.subscribe(() => {})
  try {
    await until(observer, (result) => result.isError)

    focusManager.setFocused(false)
    await readPlanLimitsAgain(client)
    expect(reads).toBe(1)
    expect(planLimitsReadOf(observer.getCurrentResult()).failed).toBe(true)

    const filled = until(observer, (result) => result.data !== undefined)
    focusManager.setFocused(true)
    await filled
    expect(reads).toBe(2)
    expect(planLimitsReadOf(observer.getCurrentResult())).toEqual({
      limits,
      failed: false,
    })

    await readPlanLimitsAgain(client)
    expect(reads).toBe(3)
    expect(planLimitsReadOf(observer.getCurrentResult()).limits).toEqual(later)
  } finally {
    keep()
    focusManager.setFocused(undefined)
    client.unmount()
    client.clear()
  }
})
