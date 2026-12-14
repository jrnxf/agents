import { expect, test } from "@playwright/test"

import { watchLiveStates, type Frame } from "./support/live-frames"

// The guard of the approve flow (live run stability, wave 4). The stream
// sends approval.request a frame or more before the stored approval. The card
// drew from the request first: the title "Allow this call?" with dead
// buttons, then the stored card replaced it and the scroll jumped. It lived
// for about 17ms, so a screenshot almost never catches it.
//
// The bug it guards: an approval card shows a placeholder title or dead
// buttons before its real question, or moves the scroll back up.
// Value score (docs/testing.md): 70. The owner saw it on a live run, and only
// a frame watcher in a real browser sees the order of the two events.

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
// A short window, so the card makes the transcript scroll.
test.use({ baseURL, viewport: { width: 1280, height: 480 } })

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

// `ask-agent` asks before it saves the note "trip" (scripts/fake-service.ts),
// and plays defer-allow.resume after Approve.
const question = 'Save the note "trip"?'
const placeholder = "Allow this call?"

const ms = (value: number) => `${Math.round(value)}ms`

// On the host the stored approval comes 17-50ms after approval.request, as
// the service stores it after the stream of the call ends. The fake service
// often sends both in one chunk, and then the old card never painted. Runs in
// the page: it holds the rest of a run stream for 50ms after an
// approval.request, as on the host.
function holdAfterRequest(): void {
  const fetchOf = window.fetch.bind(window)
  const held = async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await fetchOf(input, init)
    const accept = new Headers(init?.headers).get("accept")
    if (accept !== "text/event-stream" || response.body === null) {
      return response
    }
    const reader = response.body
      .pipeThrough(new TextDecoderStream())
      .getReader()
    const encoder = new TextEncoder()
    let buffer = ""
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const chunk = await reader.read()
        if (chunk.done) {
          if (buffer !== "") controller.enqueue(encoder.encode(buffer))
          controller.close()
          return
        }
        buffer += chunk.value
        for (let cut = buffer.indexOf("\n\n"); cut !== -1;) {
          const message = buffer.slice(0, cut + 2)
          buffer = buffer.slice(cut + 2)
          controller.enqueue(encoder.encode(message))
          if (message.includes('"approval.request"')) {
            Reflect.set(
              window,
              "holds",
              Number(Reflect.get(window, "holds") ?? 0) + 1,
            )
            await new Promise((resolve) => setTimeout(resolve, 50))
          }
          cut = buffer.indexOf("\n\n")
        }
      },
      cancel: (reason) => reader.cancel(reason),
    })
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }
  Reflect.set(window, "fetch", held)
}

test("an approval card shows its question from its first frame", async ({
  page,
  request,
}) => {
  await page.addInitScript(watchLiveStates)
  await page.addInitScript(holdAfterRequest)
  // The page must be open before the run asks, so it sees the two events
  // live, as the owner does. A run page that opens later reads the stored
  // approval only.
  await page.goto("/")
  const response = await request.post("/api/runs", {
    data: { agentId: "ask-agent" },
    headers: { origin },
  })
  expect(response.status()).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }
  // The router follows a popstate, so the page stays and its watcher too.
  await page.evaluate((path) => {
    history.pushState({}, "", path)
    dispatchEvent(new PopStateEvent("popstate"))
  }, `/runs/${run.id}`)

  const card = page.locator("[data-slot=approval-card]")
  await expect(card.locator("[data-slot=item-title]")).toHaveText(question)
  const approve = card.getByRole("button", { name: "Approve" })
  await expect(approve).toBeEnabled()
  // The frames up to the click. After it the buttons wait for the answer.
  const clickedAt = await page.evaluate(() => performance.now())
  await approve.click()
  await expect(page.locator("[data-slot=run-view]")).toHaveAttribute(
    "data-run-state",
    "succeeded",
  )

  // Without the hold the two events can come in one chunk, and the guard
  // proves nothing.
  expect(await page.evaluate(() => Reflect.get(window, "holds"))).toBe(1)
  const frames = (
    await page.evaluate(() => Reflect.get(window, "liveFrames") as Frame[])
  ).filter((frame) => frame.at < clickedAt)
  const mount = frames.findIndex((frame) => frame.cards.length > 0)
  const mountFrame = frames[mount]
  if (mountFrame === undefined) throw new Error("No frame shows a card.")
  const zero = mountFrame.at

  // The guard means something only when the page drew the run before its
  // card came.
  expect(
    frames.slice(0, mount).some((frame) => frame.state === "running"),
  ).toBe(true)

  await test.step("a card shows a placeholder title", () => {
    const found = frames.flatMap((frame) =>
      frame.cards
        .filter((shown) => shown.title !== question)
        .map((shown) => `at ${ms(frame.at - zero)}: "${shown.title}"`),
    )
    const said = frames.flatMap((frame) =>
      frame.rows.some(([, text]) => text.includes(placeholder))
        ? [`at ${ms(frame.at - zero)}: the page said "${placeholder}"`]
        : [],
    )
    expect.soft([...found, ...said]).toEqual([])
  })

  await test.step("a waiting card has a dead Deny button", () => {
    const found = frames.flatMap((frame) =>
      frame.cards
        .filter((shown) => shown.state === "pending" && shown.denyDisabled)
        .map((shown) => `at ${ms(frame.at - zero)}: "${shown.title}"`),
    )
    expect.soft(found).toEqual([])
  })

  await test.step("the scroll moves up around the card mount", () => {
    // From the frame before the card to one second after it.
    const around = frames
      .slice(Math.max(0, mount - 1))
      .filter((frame) => frame.at - zero <= 1000)
    const found: string[] = []
    let top: number | null = null
    for (const frame of around) {
      if (frame.scrollTop === null) continue
      if (top !== null && frame.scrollTop < top) {
        found.push(
          `at ${ms(frame.at - zero)}: scrollTop went from ${top} to ${frame.scrollTop}`,
        )
      }
      top = frame.scrollTop
    }
    expect.soft(found).toEqual([])
  })
})
