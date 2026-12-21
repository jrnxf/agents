// The hidden Electron check of the bridge to the runner (desktop shell spec,
// section 5.3, and issue 02), on the fake runner. Value score: 92. The
// origin check is the security boundary of the Mac: a command of the runner
// can run code, and only the page of the app may send one. The stream and
// the abort are the core promise of a live thread.

import { expect, test, type Frame, type Page } from "@playwright/test"

import { AGENT_FRAME_SANDBOX } from "../contract"
import {
  FAKE_THREAD,
  FRAME_GAP_MS,
  HTML_ATTACHMENT,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

const RUNNER = "app://app/runner"
const ATTACHMENT = `${RUNNER}/v1/attachments/${HTML_ATTACHMENT}`
const COMMANDS = `${RUNNER}/v1/threads/${FAKE_THREAD}/commands`

let runner: FakeRunner
let hidden: HiddenApp
let page: Page
/** The console lines of the window and its frames. */
const consoleLines: string[] = []

test.describe.configure({ mode: "serial" })

test.beforeAll(async () => {
  runner = await startFakeRunner()
  hidden = await startHiddenApp({
    env: { AGENTS_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  page = hidden.page
  page.on("console", (message) => consoleLines.push(message.text()))
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

test.beforeEach(async () => {
  await page.goto("app://app/settings")
  await page.waitForLoadState("load")
  // The thread list of the sidebar reads the runner too: the info, the
  // list, then the event stream, which stays open. Each check counts only
  // its own requests, so it starts once the stream of the app is open.
  await expect
    .poll(() =>
      runner.requests.some(
        ({ method, path }) => method === "GET" && path === "/v1/threads/events",
      ),
    )
    .toBe(true)
  runner.requests.length = 0
  runner.closed.length = 0
  consoleLines.length = 0
})

/** The requests that reached the fake runner, as `METHOD path`. */
function reached(): string[] {
  return runner.requests.map(({ method, path }) => `${method} ${path}`)
}

/** Waits for a line of the main process log. */
async function logged(text: string): Promise<void> {
  await expect
    .poll(() => hidden.logs.some((line) => line.includes(text)))
    .toBe(true)
}

/** Adds a frame with a `srcdoc` to the window, and gives it once it loads. */
async function addFrame(sandbox: string, srcdoc: string): Promise<Frame> {
  const before = page.frames().length
  await page.evaluate(
    ([sandbox, srcdoc]) => {
      const frame = document.createElement("iframe")
      frame.setAttribute("sandbox", sandbox)
      frame.srcdoc = srcdoc
      document.body.append(frame)
    },
    [sandbox, srcdoc] as const,
  )
  await expect.poll(() => page.frames().length).toBe(before + 1)
  const frame = page.frames()[before]
  if (frame === undefined) throw new Error("The frame did not load.")
  await frame.waitForLoadState("load")
  return frame
}

/** A GET in some context: its status, or the name of its failure. */
function fetchStatus(
  context: Page | Frame,
  url: string,
): Promise<number | string> {
  return context.evaluate(
    (url) =>
      fetch(url).then(
        (answer) => answer.status,
        (error: Error) => error.name,
      ),
    url,
  )
}

test("a command body is cut or lost on the way", async () => {
  // The window reads the runner through the bridge, with no CORS error.
  const read = await page.evaluate(async (base) => {
    const headers = { "Protocol-Version": "1" }
    const info = await fetch(`${base}/v1/info`, { headers })
    const list = await fetch(`${base}/v1/threads`, { headers })
    return {
      info: [info.status, await info.json()],
      list: [list.status, await list.json()],
    }
  }, RUNNER)
  expect(read.info).toMatchObject([200, { kind: "runner", id: "runner-fake" }])
  expect(read.list).toMatchObject([200, { threads: [{ id: FAKE_THREAD }] }])

  // 300 kB, so the body crosses the socket in more than one chunk.
  const body = JSON.stringify({
    id: "00000000-0000-4000-8000-0000000000aa",
    thread: FAKE_THREAD,
    type: "message.send",
    how: "auto",
    draft: { text: "é".repeat(150_000) },
  })
  const sent = await page.evaluate(
    async ([url, body]) => {
      const answer = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Protocol-Version": "1",
        },
        body,
      })
      return [answer.status, await answer.json()]
    },
    [COMMANDS, body] as const,
  )
  expect(sent).toEqual([
    200,
    { command: "00000000-0000-4000-8000-0000000000aa", state: "accepted" },
  ])
  const command = runner.requests.find(({ method }) => method === "POST")
  expect(command?.body).toBe(body)
  expect(command?.headers["content-type"]).toBe("application/json")
  expect(reached()).toEqual([
    "GET /v1/info",
    "GET /v1/threads",
    `POST /v1/threads/${FAKE_THREAD}/commands`,
  ])
  expect(
    consoleLines.filter((line) => /CORS|Access-Control/i.test(line)),
  ).toEqual([])
  // Chromium sends no Sec-Fetch-Dest on the `app` scheme (issue 02, item
  // 3), so the load lock of runner-loads.ts reads the resource type instead.
  expect(command?.headers["sec-fetch-dest"]).toBeUndefined()
})

test("a sandboxed frame sends a command to the runner", async () => {
  const frame = await addFrame("allow-scripts", "<p>agent html</p>")
  expect(await fetchStatus(frame, `${RUNNER}/v1/info`)).not.toBe(200)
  // A `no-cors` POST gets an opaque answer, so the frame cannot read the
  // status: only the log of the runner shows whether it went through.
  await frame.evaluate((url) => {
    return fetch(url, {
      method: "POST",
      mode: "no-cors",
      headers: { "Content-Type": "text/plain" },
      body: "{}",
    }).then(
      () => undefined,
      () => undefined,
    )
  }, COMMANDS)
  await logged("[bridge] refused POST: the initiator is null")
  expect(reached()).toEqual([])
})

test("a request with no initiator reaches the runner", async () => {
  // A fetch of the main process has no initiator, as a request that the
  // browser starts itself. Its type is `other`, so the load lock cancels it
  // before the bridge. The unit test of the bridge covers its own check.
  const result = await hidden.app.evaluate(({ net }, url) => {
    return net.fetch(url).then(
      (answer) => String(answer.status),
      (error: Error) => error.message,
    )
  }, `${RUNNER}/v1/info`)
  expect(result).toContain("ERR_BLOCKED_BY_CLIENT")
  await logged("[bridge] refused a load of type other on a runner path")
  expect(reached()).toEqual([])
})

test("an HTML answer of the runner opens as a page of the app", async () => {
  // A link in the text of an agent, clicked by the owner.
  await page.evaluate((href) => {
    const link = document.createElement("a")
    link.href = href
    link.textContent = "the attachment"
    link.id = "runner-link"
    document.body.append(link)
  }, ATTACHMENT)
  // A click of the element: a click of Playwright waits for a navigation
  // that the shell ends before it starts.
  await page.evaluate(() => document.getElementById("runner-link")?.click())
  await logged("[links] refused a navigation of the window to a runner path")
  expect(page.url()).toBe("app://app/settings")

  await page.evaluate((href) => {
    location.href = href
  }, ATTACHMENT)
  await expect
    .poll(
      () =>
        hidden.logs.filter((line) =>
          line.includes("refused a navigation of the window to a runner"),
        ).length,
    )
    .toBe(2)
  expect(page.url()).toBe("app://app/settings")

  // A frame that loads a runner path by URL. The CSP of the page
  // (`frame-src 'none'`) refuses it in the renderer, before the navigation
  // lock of the main process sees it.
  await page.evaluate((src) => {
    const frame = document.createElement("iframe")
    frame.src = src
    document.body.append(frame)
  }, ATTACHMENT)
  await expect
    .poll(() =>
      consoleLines.some(
        (line) =>
          line.includes(`Framing '${ATTACHMENT}'`) &&
          line.includes("frame-src"),
      ),
    )
    .toBe(true)

  // A script and a style that the test adds through the DevTools protocol,
  // as a bad dependency could add them.
  const loads = await page.evaluate(
    (url) =>
      Promise.all(
        [
          Object.assign(document.createElement("script"), { src: url }),
          Object.assign(document.createElement("link"), {
            rel: "stylesheet",
            href: url,
          }),
        ].map(
          (element) =>
            new Promise<string>((done) => {
              element.addEventListener("load", () => done("load"))
              element.addEventListener("error", () => done("error"))
              document.head.append(element)
            }),
        ),
      ),
    ATTACHMENT,
  )
  expect(loads).toEqual(["error", "error"])
  await logged("[bridge] refused a load of type script on a runner path")
  await logged("[bridge] refused a load of type stylesheet on a runner path")

  expect(await page.title()).not.toBe("attachment ran")
  expect(reached()).toEqual([])

  // A fetch of the page gets the answer, with the two headers.
  const headers = await page.evaluate(async (url) => {
    const answer = await fetch(url)
    return [
      answer.status,
      answer.headers.get("Content-Security-Policy"),
      answer.headers.get("X-Content-Type-Options"),
    ]
  }, ATTACHMENT)
  expect(headers).toEqual([200, "sandbox", "nosniff"])
})

test("agent HTML in its frame runs a script or reaches the runner", async () => {
  // The agent HTML part of the web UI: the HTML comes through the bridge,
  // and goes to a sandboxed frame as `srcdoc`, never as `src`.
  const html = await page.evaluate(
    (url) => fetch(url).then((answer) => answer.text()),
    ATTACHMENT,
  )
  const frame = await addFrame(AGENT_FRAME_SANDBOX, html)
  await expect
    .poll(() => frame.locator("#agent").textContent())
    .toBe("agent html")
  expect(await frame.title()).toBe("attachment")
  await expect
    .poll(() =>
      consoleLines.some((line) => line.includes("Blocked script execution")),
    )
    .toBe(true)

  const inside = await frame.evaluate(() => ({
    domain: document.domain,
    origin: location.origin,
  }))
  expect(inside).toEqual({ domain: "", origin: "null" })
  expect(await fetchStatus(frame, `${RUNNER}/v1/info`)).not.toBe(200)
  expect(
    await page.evaluate(() =>
      document.querySelector("iframe")?.hasAttribute("src"),
    ),
  ).toBe(false)
  // Only the fetch of the page reached the runner: no script of the
  // attachment ran anywhere.
  expect(reached()).toEqual([`GET /v1/attachments/${HTML_ATTACHMENT}`])
})

test("the stream reaches the window in one batch", async () => {
  const times = await page.evaluate(async (url) => {
    const answer = await fetch(url, { headers: { "Protocol-Version": "1" } })
    const reader = answer.body?.pipeThrough(new TextDecoderStream()).getReader()
    if (reader === undefined) throw new Error("The stream has no body.")
    const seen: number[] = []
    while (seen.length < 6) {
      const chunk = await reader.read()
      if (chunk.done) break
      const frames = chunk.value.split("event: thread").length - 1
      for (let n = 0; n < frames; n += 1) seen.push(performance.now())
    }
    await reader.cancel()
    return seen
  }, `${RUNNER}/v1/threads/events`)
  expect(times).toHaveLength(6)
  // Each frame comes on its own, about FRAME_GAP_MS after the last one. A
  // bridge that held the body would give them all at once, or never.
  const gaps = times.slice(1).map((time, n) => time - (times[n] ?? time))
  const spread = (times.at(-1) ?? 0) - (times[0] ?? 0)
  expect(spread).toBeGreaterThan(FRAME_GAP_MS * 3)
  expect(gaps.filter((gap) => gap > FRAME_GAP_MS / 2).length).toBeGreaterThan(2)
})

test("an aborted fetch leaves the runner stream open", async () => {
  const abortedAt = await page.evaluate(async (url) => {
    const control = new AbortController()
    const answer = await fetch(url, {
      headers: { "Protocol-Version": "1" },
      signal: control.signal,
    })
    const reader = answer.body?.getReader()
    await reader?.read()
    control.abort()
    return Date.now()
  }, `${RUNNER}/v1/threads/events`)
  await expect
    .poll(() => runner.closed.some(({ path }) => path === "/v1/threads/events"))
    .toBe(true)
  const closed = runner.closed.find(({ path }) => path === "/v1/threads/events")
  expect((closed?.at ?? Infinity) - abortedAt).toBeLessThan(1000)
})
