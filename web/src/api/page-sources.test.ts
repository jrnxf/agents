import { expect, test } from "bun:test"

import { pageSources } from "./page-sources"

const origin = "https://agents.example.com"

// Bug: the browser app loses the host threads, because the sidebar reads
// only the runner list, which the service does not serve (decision 0008).
test("the browser build reads the host threads, and the shell reads only its runner", () => {
  const kinds = (inShell: boolean) =>
    pageSources(origin, { dev: false, inShell }).map(
      (source) => `${source.kind} ${source.baseUrl}`,
    )
  expect(kinds(false)).toEqual([`host ${origin}`])
  expect(kinds(true)).toEqual([`runner ${origin}/runner`])
})
