import { expect, test } from "bun:test"

import { FAKE_BASE, threadSources } from "./thread-sources"

const origin = "https://agents.example.com"

const kinds = (build: { dev: boolean; inShell: boolean }) =>
  threadSources(origin, build).map(
    (source) => `${source.kind} ${source.baseUrl}`,
  )

// Bug: the browser app loses the host threads, because the sidebar reads
// only the runner list, which the service does not serve (decision 0008).
test("the browser build reads the host threads, and the shell reads only its runner", () => {
  expect(kinds({ dev: false, inShell: false })).toEqual([`host ${origin}`])
  expect(kinds({ dev: false, inShell: true })).toEqual([
    "runner app://app/runner",
  ])
})

// Bug: a dev build lists fake rows in the shell, whose thread view reads
// only the bridge, so the row opens nothing; or it drops the host threads in
// the browser.
test("a dev build adds the fake source in the browser only", () => {
  expect(kinds({ dev: true, inShell: false })).toEqual([
    `host ${origin}`,
    `runner ${FAKE_BASE}`,
  ])
  expect(kinds({ dev: true, inShell: true })).toEqual([
    "runner app://app/runner",
  ])
})
