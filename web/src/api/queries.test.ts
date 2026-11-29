import { describe, expect, test } from "bun:test"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement } from "react"
import { renderToString } from "react-dom/server"

// A real QueryClient and the real hooks, with the service faked at fetch.
// The api object of the app keeps the fetch of its first call, so the fake
// goes in before the import.
let status = 200
const run = { id: "r1", agentId: "echo" }
globalThis.fetch = (async () =>
  new Response(
    JSON.stringify(
      status === 200
        ? { run }
        : { error: { code: "conflict", message: "The run ended first." } }
    ),
    { status, headers: { "Content-Type": "application/json" } }
  )) as unknown as typeof fetch
const queries = await import("./queries")

const feedKey = ["runs", "feed", "all", "all"]

type Mutate = { mutateAsync: (variables: never) => Promise<unknown> }

/** Renders the hook in a real client, and gives back the client and the hook. */
function mount(hook: () => unknown) {
  const client = new QueryClient()
  let mutation: Mutate | undefined
  const Probe = () => {
    mutation = hook() as Mutate
    return null
  }
  renderToString(
    createElement(QueryClientProvider, { client }, createElement(Probe))
  )
  if (!mutation) throw new Error("the hook did not render")
  return { client, mutation }
}

async function feedStale(hook: () => unknown, variables: unknown) {
  const { client, mutation } = mount(hook)
  client.setQueryData(feedKey, { pages: [] })
  expect(client.getQueryState(feedKey)?.isInvalidated).toBe(false)
  await mutation.mutateAsync(variables as never).catch(() => undefined)
  return client.getQueryState(feedKey)?.isInvalidated
}

// Bug: a run control leaves the feed of all agents stale, so a cancelled or
// retried run keeps its old state in the feed until a reload.
describe("the run mutations refresh the feed of all agents", () => {
  const approve = { approvalId: "a1", decision: "approve" }
  const cases: [string, number, () => unknown, unknown][] = [
    [
      "start",
      200,
      () => queries.useStartRun(),
      { agentId: "echo", input: "a" },
    ],
    ["cancel", 200, () => queries.useCancelRun("r1"), undefined],
    ["approval", 200, () => queries.useAnswerApproval("r1"), approve],
    ["retry", 200, () => queries.useRetryRun("r1"), { fromStep: null }],
    // A failed cancel and a failed answer change the lists too.
    ["a failed cancel", 409, () => queries.useCancelRun("r1"), undefined],
    ["a failed answer", 409, () => queries.useAnswerApproval("r1"), approve],
  ]
  for (const [name, code, hook, variables] of cases) {
    test(name, async () => {
      status = code
      expect(await feedStale(hook, variables)).toBe(true)
    })
  }
})
