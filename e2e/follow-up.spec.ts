import { expect, test } from "@playwright/test"

import { sharedState } from "./support/session"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL, storageState: sharedState() })

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

// The pr-agent of scripts/fake-service.ts opens pull request 7 in its first
// run. Its follow-up plays a plain text answer.
test("a message after the pull request continues the session in the same chat", async ({
  page,
  request,
}) => {
  const started = await request.post("/api/runs", {
    data: { agentId: "pr-agent" },
    headers: { origin },
  })
  expect(started.status()).toBe(201)
  const { run } = (await started.json()) as { run: { id: string } }

  await page.goto(`/runs/${run.id}`)
  // :visible, as the new run loads behind the shown one until it can show.
  const view = page.locator("[data-slot=run-view]:visible")
  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  const card = page.locator("[data-slot=pr-card]")
  await expect(card).toHaveCount(1)
  await expect(card).toContainText("#7")

  // The page stays in place during the follow-up: the skeleton of the run
  // screen never shows (a move of the route used to show it). The message
  // shows at Send, below the run that the owner answers, before the new run
  // swaps in (it used to show only with the new run).
  const message = "Add a test for the packing list."
  await page.evaluate(
    ({ message, runId }) => {
      const seen = { skeleton: false, early: false }
      Object.assign(window, { seen })
      new MutationObserver(() => {
        const skeletons = document.querySelectorAll(
          "[data-screen=run][aria-busy]",
        )
        for (const skeleton of skeletons) {
          if (skeleton.checkVisibility({ visibilityProperty: true })) {
            seen.skeleton = true
          }
        }
        const shown = document.querySelector<HTMLElement>(
          `[data-slot=run-view][data-run-id="${runId}"]`,
        )
        if (
          shown?.checkVisibility({ visibilityProperty: true }) === true &&
          [...shown.querySelectorAll("[data-from=user]")].some((node) =>
            node.textContent?.includes(message),
          )
        ) {
          seen.early = true
        }
      }).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
      })
    },
    { message, runId: run.id },
  )

  await page.getByLabel("Message the agent").fill(message)
  await page.getByRole("button", { name: "Send", exact: true }).click()

  // The follow-up is a new run. It swaps in at the bottom, and the link
  // then moves to it.
  await expect(view).not.toHaveAttribute("data-run-id", run.id)
  const next = (await view.getAttribute("data-run-id")) ?? ""
  await expect(page).toHaveURL(new RegExp(`/runs/${next}$`))
  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  const seen = await page.evaluate(
    () =>
      (window as unknown as { seen: { skeleton: boolean; early: boolean } })
        .seen,
  )
  expect(seen).toEqual({ skeleton: false, early: true })

  // The chat keeps one card of the same pull request, and the message of
  // the owner shows below it.
  await expect(card).toHaveCount(1)
  await expect(card).toContainText("#7")
  const text = page.getByLabel("Run transcript").getByText(message)
  await expect(text).toBeVisible()
  const below = await text.evaluate((node) => {
    const card = document.querySelector("[data-slot=pr-card]")
    return (
      card !== null &&
      Boolean(
        card.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING,
      )
    )
  })
  expect(below).toBe(true)
})
