import { describe, expect, mock, test } from "bun:test"
import type { QueryKey } from "@tanstack/react-query"

// The hooks need a React tree. These tests need only the options that each
// mutation hook builds, so the two hooks of TanStack Query give them back.
const invalidated: QueryKey[] = []
const fakeClient = {
  invalidateQueries: ({ queryKey }: { queryKey: QueryKey }) => {
    invalidated.push(queryKey)
    return Promise.resolve()
  },
}
const real = await import("@tanstack/react-query")
void mock.module("@tanstack/react-query", () => ({
  ...real,
  useQueryClient: () => fakeClient,
  useMutation: (options: unknown) => options,
}))
const queries = await import("./queries")

type Options = {
  onSuccess?: (data: unknown) => void
  onSettled?: (data: unknown) => void
}

const answer = { run: { id: "r1", agentId: "echo" } }

function settle(options: Options, data: unknown) {
  invalidated.length = 0
  options.onSuccess?.(data)
  options.onSettled?.(data)
  return invalidated.map((key) => key.join("/"))
}

describe("the run mutations refresh the feed of all agents", () => {
  const cases: [string, () => Options][] = [
    ["start", () => queries.useStartRun() as Options],
    ["cancel", () => queries.useCancelRun("r1") as Options],
    ["approval", () => queries.useAnswerApproval("r1") as Options],
    ["retry", () => queries.useRetryRun("r1") as Options],
  ]
  for (const [name, hook] of cases) {
    test(name, () => {
      expect(settle(hook(), answer)).toContain("runs/feed")
    })
  }

  test("a failed cancel and a failed answer refresh it too", () => {
    expect(settle(queries.useCancelRun("r1") as Options, undefined)).toContain(
      "runs/feed"
    )
    expect(
      settle(queries.useAnswerApproval("r1") as Options, undefined)
    ).toContain("runs/feed")
  })
})
