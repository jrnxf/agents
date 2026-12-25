import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import { recentQuery } from "@/api/queries"
import { useRepositoryPick } from "@/components/repository-field"

import type { RunListResponse } from "@platform/http/api-types"

const name = "example-org/widgets"

/** The repository of a start, and the name that the picker draws. */
function Pick() {
  const pick = useRepositoryPick("echo")
  return <output>{JSON.stringify([pick.value, pick.expected])}</output>
}

// The bug: a start while the repository list loads runs on the repository
// of the last run, which may have left the list. The picker draws that name
// under a skeleton, but only the list may make it the repository of a start.
// The start of the new thread composer sends value, never expected.
test("while the list loads, the repository of the last run is no pick", () => {
  const client = new QueryClient()
  client.setQueryData(recentQuery("echo").queryKey, {
    runs: [{ workspace: { repository: name } }],
  } as unknown as RunListResponse)
  // The list query has no data, so it is pending, as while it loads.
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Pick />
    </QueryClientProvider>,
  )
  const shown = /<output>(.*)<\/output>/.exec(html)?.[1] ?? "[]"
  const [value, expected] = JSON.parse(shown.replaceAll("&quot;", '"')) as [
    string | null,
    string | null,
  ]
  expect(expected).toBe(name)
  expect(value).toBeNull()
})
