import { expect, test } from "bun:test"

import { FAKE_BASE, threadSources } from "./thread-sources"

const origin = "https://agents.example.com"

const kinds = (build: { dev: boolean; inShell: boolean; hub?: boolean }) =>
  threadSources(origin, { hub: false, http2: true, ...build }).map(
    (source) => `${source.kind} ${source.baseUrl}`,
  )

// Bug: the browser app loses the host threads, because the sidebar reads
// only the runner list, which the service does not serve (decision 0008);
// or it lists no hub, so the phone shows no thread of a Mac; or the shell
// with no hub lists one, and the bridge answers 404 under a banner.
test("the browser reads the host and its hub, and the shell reads the hub only once paired", () => {
  expect(kinds({ dev: false, inShell: false })).toEqual([
    `host ${origin}`,
    `hub ${origin}`,
  ])
  expect(kinds({ dev: false, inShell: true })).toEqual([
    "runner app://app/runner",
  ])
  expect(kinds({ dev: false, inShell: true, hub: true })).toEqual([
    "runner app://app/runner",
    "hub app://app/hub",
  ])
  // Over HTTP/1.1 the hub shares the 6 connections of its origin.
  const caps = (http2: boolean) =>
    threadSources(origin, {
      dev: false,
      inShell: false,
      hub: false,
      http2,
    }).map((source) => source.tailCap)
  expect(caps(false)).toEqual([undefined, 2])
  expect(caps(true)).toEqual([undefined, undefined])
})

// Bug: a dev build lists fake rows in the shell, whose thread view reads
// only the bridge, so the row opens nothing; or it drops the host threads in
// the browser.
test("a dev build adds the fake source in the browser only", () => {
  expect(kinds({ dev: true, inShell: false })).toEqual([
    `host ${origin}`,
    `hub ${origin}`,
    `runner ${FAKE_BASE}`,
  ])
  expect(kinds({ dev: true, inShell: true })).toEqual([
    "runner app://app/runner",
  ])
})
