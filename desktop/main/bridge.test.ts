// The bridge to the runner on the fake runner, with no Electron. The hidden
// Electron check (desktop/e2e/bridge.spec.ts) proves what Chromium sends;
// this file proves what the bridge does with it, on every CI run.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { join } from "node:path"

import {
  FAKE_THREAD,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { runnerBridge } from "./bridge"

let runner: FakeRunner

beforeAll(async () => {
  runner = await startFakeRunner()
})

afterAll(async () => {
  await runner.stop()
})

/** A request of the scheme, with the initiator that Electron sets. */
function schemeRequest(
  path: string,
  options: {
    initiator?: string
    dest?: string
    method?: string
    body?: string
  } = {},
): Request {
  const headers = new Headers({ "Protocol-Version": "1" })
  if (options.dest !== undefined) headers.set("Sec-Fetch-Dest", options.dest)
  const request = new Request(`app://app${path}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body === undefined ? {} : { body: options.body }),
  })
  return options.initiator === undefined
    ? request
    : Object.assign(request, { initiatorOrigin: options.initiator })
}

// A request of agent HTML (a sandboxed frame), of another origin, or that
// the browser started itself must not reach the runner: a command can run
// code on the Mac. Nor may a runner answer load as a page, a frame or a
// script of the app origin.
test("a request that is not a fetch of the page of the app never reaches the runner", async () => {
  const bridge = runnerBridge(runner.path)
  const refused: Request[] = [
    schemeRequest("/runner/v1/info", { initiator: "null" }),
    schemeRequest("/runner/v1/info"),
    schemeRequest("/runner/v1/info", { initiator: "https://example.com" }),
    schemeRequest("/runner/v1/info", { initiator: "app://app.example.com" }),
    schemeRequest(`/runner/v1/threads/${FAKE_THREAD}/commands`, {
      initiator: "null",
      method: "POST",
      body: "{}",
    }),
    ...[
      "document",
      "iframe",
      "frame",
      "object",
      "embed",
      "script",
      "style",
      "worker",
      "sharedworker",
      "serviceworker",
    ].map((dest) =>
      schemeRequest("/runner/v1/attachments/a", {
        initiator: "app://app",
        dest,
      }),
    ),
  ]
  for (const request of refused) {
    const answer = await bridge(request)
    expect(answer.status).toBe(403)
    expect(answer.headers.get("Content-Security-Policy")).toBe("sandbox")
    expect(answer.headers.get("X-Content-Type-Options")).toBe("nosniff")
  }
  expect(runner.requests).toEqual([])
})

// A command that loses its body or its path on the way does the wrong
// thing, or nothing, on the Mac. A stopped runner must give an answer that
// the window can read, not a hang.
test("a command of the page reaches the runner whole, and a missing socket answers 503", async () => {
  const bridge = runnerBridge(runner.path)
  const body = JSON.stringify({
    id: "00000000-0000-4000-8000-0000000000aa",
    thread: FAKE_THREAD,
    type: "message.send",
    how: "auto",
    draft: { text: "x".repeat(200_000) },
  })
  const answer = await bridge(
    schemeRequest(`/runner/v1/threads/${FAKE_THREAD}/commands?try=1`, {
      initiator: "app://app",
      dest: "empty",
      method: "POST",
      body,
    }),
  )
  expect(answer.status).toBe(200)
  expect(answer.headers.get("Content-Security-Policy")).toBe("sandbox")
  expect(await answer.json()).toEqual({
    command: "00000000-0000-4000-8000-0000000000aa",
    state: "accepted",
  })
  const [got] = runner.requests
  expect(got?.path).toBe(`/v1/threads/${FAKE_THREAD}/commands?try=1`)
  expect(got?.headers["protocol-version"]).toBe("1")
  expect(got?.body).toBe(body)

  const gone = await runnerBridge(join(runner.path, "..", "none.sock"))(
    schemeRequest("/runner/v1/info", { initiator: "app://app" }),
  )
  expect(gone.status).toBe(503)
  expect(await gone.json()).toMatchObject({ code: "runner_unreachable" })
})
