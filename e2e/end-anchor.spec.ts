// An End press at the end of a thread, then a block above the view grows
// (PR 828). Value score: 62. While the thread follows the end, the scroller
// turns scroll anchoring off on its viewport. An owner input that stops the
// follow must turn it on again, or a block that grows above the view pushes
// the text down. Only a browser lays out a page with scroll anchoring.
//
// The bug: End at the end stopped the follow and left anchoring off, so the
// text moved 120px down when a block above the view grew by 120px.

import { expect, test } from "@playwright/test"

import { sharedState } from "./support/session"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
// A short window, so the plan of the run fills more than the view.
test.use({
  baseURL,
  storageState: sharedState(),
  viewport: { width: 640, height: 420 },
})

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

test("an End press at the end keeps the text in place when a block above grows", async ({
  page,
  request,
}) => {
  // The plan of the run streams for about 15s before the check starts.
  test.setTimeout(45_000)
  const started = await request.post("/api/runs", {
    data: { agentId: "echo", input: "plan" },
    headers: { origin },
  })
  expect(started.status()).toBe(201)
  const { run } = (await started.json()) as { run: { id: string } }
  await expect
    .poll(
      async () => {
        const response = await request.get(`/api/runs/${run.id}`)
        return ((await response.json()) as { run: { state: string } }).run.state
      },
      { timeout: 30_000 },
    )
    .toBe("succeeded")

  await page.goto(`/threads/${run.id}`)
  const view = page.locator(
    '[data-slot=message-scroller-viewport][aria-label="Run transcript"]',
  )
  // The thread opens at the end, with the message of the owner wholly above
  // the view.
  await expect
    .poll(() =>
      view.evaluate((node) => {
        const ask = node.querySelector("[data-slot=message][data-from=user]")
        return {
          above:
            ask !== null &&
            ask.getBoundingClientRect().bottom <
              node.getBoundingClientRect().top,
          end: node.scrollHeight - node.clientHeight - node.scrollTop < 2,
        }
      }),
    )
    .toEqual({ above: true, end: true })

  await view.focus()
  await page.keyboard.press("End")

  // The message above the view grows by 120px, as a late image does. The
  // reply in the view must stay where it is.
  const moved = await view.evaluate(async (node) => {
    await new Promise((done) => requestAnimationFrame(done))
    const ask = node.querySelector<HTMLElement>(
      "[data-slot=message][data-from=user]",
    )
    const reply = node.querySelector("[data-slot=agent-message]")
    if (ask === null || reply === null) throw new Error("No message shows.")
    const before = reply.getBoundingClientRect().top
    ask.style.paddingBottom = "120px"
    for (let index = 0; index < 6; index++) {
      await new Promise((done) => requestAnimationFrame(done))
    }
    return Math.round(reply.getBoundingClientRect().top - before)
  })
  expect(moved).toBe(0)
})
