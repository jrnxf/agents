// The bridge to the runner on the fake runner, with no Electron. The hidden
// Electron check (desktop/e2e/bridge.spec.ts) proves what Chromium sends;
// this file proves what the bridge does with it, on every CI run.

import { PROTOCOL_VERSION } from "@jrnxf/agents/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { Agent } from "node:https"
import { join } from "node:path"

import {
  FAKE_THREAD,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { hubBridge, runnerBridge } from "./bridge"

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
  const headers = new Headers({ "Protocol-Version": String(PROTOCOL_VERSION) })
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
  expect(got?.headers["protocol-version"]).toBe(String(PROTOCOL_VERSION))
  expect(got?.body).toBe(body)

  const gone = await runnerBridge(join(runner.path, "..", "none.sock"))(
    schemeRequest("/runner/v1/info", { initiator: "app://app" }),
  )
  expect(gone.status).toBe(503)
  expect(await gone.json()).toMatchObject({
    code: "runner_unreachable",
    reason: "starting",
  })
})

// A runner that takes the connection and then hangs (stuck on a lock, or
// paused) must not hang the window for good: the bridge answers 504 and
// drops the connection. The timer must stop at the answer, or it would cut
// each live stream at the same time.
test("a runner that never answers gives a 504 in time, and a stream outlives the timer", async () => {
  const hung = await startFakeRunner({
    routes: [{ method: "GET", path: /^\/v1\/hang$/, handle: () => {} }],
  })
  try {
    const timeoutMs = 200
    const bridge = runnerBridge(hung.path, { answerTimeoutMs: timeoutMs })
    const started = performance.now()
    const answer = await bridge(
      schemeRequest("/runner/v1/hang", { initiator: "app://app" }),
    )
    expect(performance.now() - started).toBeLessThan(timeoutMs + 1_000)
    expect(answer.status).toBe(504)
    expect(await answer.json()).toMatchObject({ code: "runner_timeout" })
    await waitFor(() => hung.closed.some((one) => one.path === "/v1/hang"))

    const stream = await bridge(
      schemeRequest("/runner/v1/threads/events", { initiator: "app://app" }),
    )
    expect(stream.status).toBe(200)
    const reader = stream.body?.getReader()
    if (reader === undefined) throw new Error("The stream has no body.")
    const decoder = new TextDecoder()
    let text = ""
    const until = performance.now() + timeoutMs * 3
    while (performance.now() < until) {
      const { value, done } = await reader.read()
      if (done) throw new Error("The stream ended at the timer.")
      text += decoder.decode(value)
    }
    await reader.cancel()
    expect(text).toContain("event: thread")
  } finally {
    await hung.stop()
  }
})

// The scheme of the app never hands such a path to the bridge (scheme.test.ts).
// The bridge refuses it as well, so a change of the scheme cannot open it.
test("a hub path with an escape that does not decode never reaches the hub", async () => {
  // Bug: a path such as /v1/pair%u002fredeem went to the hub, and a proxy
  // that reads %u002f as a slash would redeem a code for the window.
  const bridge = hubBridge({
    access: async () => ({
      origin: "https://hub.example.com",
      credential: "agd_test",
      credentialId: "device-1",
    }),
    agent: () => new Agent(),
  })
  for (const path of ["/v1/pair%u002fredeem", "/v1/pair%c0%afredeem"]) {
    const answer = await bridge(
      schemeRequest(`/hub${path}`, { initiator: "app://app", method: "POST" }),
    )
    expect(answer.status, path).toBe(400)
  }
})

async function waitFor(check: () => boolean): Promise<void> {
  const until = performance.now() + 2_000
  while (!check()) {
    if (performance.now() > until) throw new Error("The wait timed out.")
    await Bun.sleep(10)
  }
}
