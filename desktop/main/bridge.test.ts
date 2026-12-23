// The bridge to the runner on the fake runner, with no Electron. The hidden
// Electron check (desktop/e2e/bridge.spec.ts) proves what Chromium sends;
// this file proves what the bridge does with it, on every CI run.

import { PROTOCOL_VERSION } from "@jrnxf/agents/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { Agent, createServer } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  FAKE_THREAD,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { HUB_BODY_MAX, hubBridge, runnerBridge } from "./bridge"

import type { IncomingHttpHeaders } from "node:http"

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
    body?: BodyInit
    headers?: Record<string, string>
  } = {},
): Request {
  const headers = new Headers({
    "Protocol-Version": String(PROTOCOL_VERSION),
    ...options.headers,
  })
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

type TlsHub = {
  bridge: ReturnType<typeof hubBridge>
  /** Each request that reached the hub, in order. */
  seen: { path: string; headers: IncomingHttpHeaders; bytes: number }[]
  stop(): Promise<void>
}

/** A hub on loopback with a certificate of its own, and its bridge. */
async function startTlsHub(): Promise<TlsHub> {
  const folder = mkdtempSync(join(tmpdir(), "bridge-hub-"))
  const key = join(folder, "key.pem")
  const cert = join(folder, "cert.pem")
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  )
  const seen: TlsHub["seen"] = []
  const hub = createServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    (request, response) => {
      let bytes = 0
      request.on("data", (chunk: Buffer) => (bytes += chunk.length))
      request.on("end", () => {
        seen.push({ path: request.url ?? "", headers: request.headers, bytes })
        response.writeHead(200, { "content-type": "application/json" })
        response.end("{}")
      })
    },
  )
  await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve))
  const address = hub.address()
  if (address === null || typeof address === "string") {
    throw new Error("The hub has no port.")
  }
  const agent = new Agent({ ca: readFileSync(cert) })
  const bridge = hubBridge({
    access: async () => ({
      origin: `https://127.0.0.1:${address.port}`,
      credential: "agd_test",
      credentialId: "device-1",
    }),
    agent: () => agent,
  })
  return {
    bridge,
    seen,
    async stop() {
      agent.destroy()
      hub.closeAllConnections()
      await new Promise<void>((resolve) => hub.close(() => resolve()))
      rmSync(folder, { recursive: true, force: true })
    },
  }
}

// A proxy in front of the hub may act on a header that the window sets, or
// cut a path at a NUL, and then route the request as a redeem.
test("a header or a path that a proxy may read as a redeem never reaches the hub", async () => {
  // Bug: the bridge passed each header of the window but four, so
  // X-Original-URL reached the hub. A path with %00 reached it as it was.
  const hub = await startTlsHub()
  try {
    const read = await hub.bridge(
      schemeRequest("/hub/v1/threads", {
        initiator: "app://app",
        headers: { "X-Original-URL": "/v1/pair/redeem" },
      }),
    )
    expect(read.status).toBe(200)
    const nul = await hub.bridge(
      schemeRequest("/hub/v1/pair/redeem%00.json", {
        initiator: "app://app",
        method: "POST",
      }),
    )
    expect(nul.status).toBe(400)
    expect(hub.seen.map(({ path }) => path)).toEqual(["/v1/threads"])
    expect(hub.seen[0]?.headers["x-original-url"]).toBeUndefined()
  } finally {
    await hub.stop()
  }
})

// A body over the cap would fill the memory of the main process, as the
// bridge reads the whole body to send its length (the hidden Electron check
// proves that an upload of the window reaches the hub, hub.spec.ts).
test("a body over the cap of the hub never reaches the hub", async () => {
  const hub = await startTlsHub()
  try {
    const answer = await hub.bridge(
      schemeRequest("/hub/api/attachments?name=big.bin", {
        initiator: "app://app",
        method: "POST",
        body: new Uint8Array(HUB_BODY_MAX + 1),
      }),
    )
    expect(answer.status).toBe(413)
    expect(hub.seen).toEqual([])
  } finally {
    await hub.stop()
  }
})

async function waitFor(check: () => boolean): Promise<void> {
  const until = performance.now() + 2_000
  while (!check()) {
    if (performance.now() > until) throw new Error("The wait timed out.")
    await Bun.sleep(10)
  }
}
