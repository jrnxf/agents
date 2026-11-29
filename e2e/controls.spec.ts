import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

// What the fixture agents play is in scripts/fake-service.ts:
// - `ask-agent` asks before it saves the note "trip". With the input "two" it
//   asks for two calls in one turn.
// - `failing-tool` fails at step 4, and steps 1 to 3 are the ones to reuse.
// - `slow-tool` plays notes-plan. Its last text starts about 8 s after the
//   start and streams for about 7 s, with no model call after it.
const planStart = "Here is the plan for the week."
// The note of the recorded denial (tests/fixtures/sdk/defer-deny.resume).
const denyNote = "not now, the trip is cancelled."

type Started = { id: string; number: number }

async function startRun(
  request: APIRequestContext,
  agentId: string,
  input?: string
): Promise<Started> {
  // The service accepts a state change only with its own Origin.
  const response = await request.post("/api/runs", {
    data: input === undefined ? { agentId } : { agentId, input },
    headers: { origin },
  })
  expect(response.status()).toBe(201)
  const { run } = (await response.json()) as { run: Started }
  return run
}

type Stored = {
  seq: number
  type: string
  id?: string
  state?: string
  note?: string | null
}

// The stored events of an ended run: the event stream replays them, sends
// `end` and closes.
async function storedEvents(
  request: APIRequestContext,
  runId: string
): Promise<Stored[]> {
  const response = await request.get(`/api/runs/${runId}/events`)
  expect(response.status()).toBe(200)
  return (await response.text())
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice("data: ".length)) as Stored)
    .filter((event) => typeof event.seq === "number")
}

// A short window, so that an approval card is taller than the transcript.
const shortWindow = { width: 1280, height: 460 }

type Screen = { view: Locator; transcript: Locator; cards: Locator }

async function openRun(page: Page, runId: string): Promise<Screen> {
  await page.goto(`/runs/${runId}`)
  return {
    view: page.locator("[data-slot=run-view]"),
    transcript: page.getByLabel("Run transcript"),
    cards: page.locator("[data-slot=approval-card]"),
  }
}

// Scrolls the transcript to its start with the wheel, as the owner does.
async function scrollToStart(page: Page, transcript: Locator): Promise<void> {
  await transcript.hover()
  await page.mouse.wheel(0, -10_000)
}

// The run id of the page, once it is not the run that the test opened.
async function nextRunId(page: Page, from: string): Promise<string> {
  await expect(page).not.toHaveURL(new RegExp(`/runs/${from}$`))
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/)
  return new URL(page.url()).pathname.split("/").at(-1) ?? ""
}

test("Approve at the card runs the call, and the run goes on", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "ask-agent")
  const { view, transcript, cards } = await openRun(page, run.id)
  await expect(view).toHaveAttribute("data-run-state", "waiting")

  // The card shows what the tool says about its call.
  await expect(cards).toHaveCount(1)
  const card = cards.first()
  await expect(card.getByText('Save the note "trip"?')).toBeVisible()
  await expect(card.getByText("demo.save_note")).toBeVisible()
  await expect(
    card.getByText("Writes a note to the notes of the owner.")
  ).toBeVisible()
  await expect(card.getByRole("term")).toHaveText(["Title", "Body", "Why"])
  await expect(card.getByRole("definition")).toHaveText([
    "trip",
    "pack the tent",
    /User asked me to save a note titled "trip"/,
  ])
  await expect(card.getByText("The run waits until you answer.")).toBeVisible()

  await card.getByRole("button", { name: "Approve" }).click()

  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  await expect(cards).toHaveCount(0)
  // The call ran, and the model wrote its answer.
  await expect(transcript.getByText("Saved the note trip.")).toBeVisible()
  await expect(transcript.getByText(/^I saved the note "trip"/)).toBeVisible()
  const answer = (await storedEvents(request, run.id)).find(
    (event) => event.type === "approval.update"
  )
  expect(answer).toMatchObject({ state: "approved", note: null })
})

test("Deny sends the note of the composer with the answer", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "ask-agent")
  const { view, transcript, cards } = await openRun(page, run.id)
  await expect(view).toHaveAttribute("data-run-state", "waiting")

  const card = cards.first()
  // The card has no note field. The composer holds the note.
  await expect(card.getByRole("textbox")).toHaveCount(0)
  const composer = page.getByRole("textbox", { name: "Note for your answer" })
  await expect(composer).toHaveAttribute("placeholder", /with your answer/)
  await composer.fill(denyNote)
  await card.getByRole("button", { name: "Deny" }).click()

  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  await expect(cards).toHaveCount(0)
  const answer = (await storedEvents(request, run.id)).find(
    (event) => event.type === "approval.update"
  )
  expect(answer).toMatchObject({ state: "denied", note: denyNote })

  // The step says that the owner denied the call, and it opens to what the
  // model got: the denial with the note.
  const step = transcript.locator("[data-slot=step][data-step='1']")
  await expect(step).toContainText("Denied demo.save_note")
  await expect(step.getByText("you denied this call")).toBeVisible()
  await step.getByText("Denied demo.save_note").click()
  await expect(step.getByText(new RegExp(denyNote))).toBeVisible()
  await expect(
    transcript.getByText(/^I couldn't save the "trip" note/)
  ).toBeVisible()
})

test("two calls of one turn each get a card, and the run goes on after the last answer", async ({
  page,
  request,
}) => {
  await page.setViewportSize(shortWindow)
  const run = await startRun(request, "ask-agent", "two")
  const { view, cards } = await openRun(page, run.id)
  await expect(view).toHaveAttribute("data-run-state", "waiting")
  await expect(cards).toHaveCount(2)
  const note = cards.nth(0)
  const mail = cards.nth(1)
  await expect(note.getByText('Save the note "trip"?')).toBeVisible()
  await expect(mail.getByText("Send a mail to crew@example.com?")).toBeVisible()

  // The transcript is at its end, so the buttons of the last card are in
  // view and the pinned bar has nothing to stand in for.
  const bar = page.locator("[data-slot=pinned-bar]")
  await expect(mail.getByRole("button", { name: "Approve" })).toBeInViewport()
  await expect(
    note.getByRole("button", { name: "Approve" })
  ).not.toBeInViewport()
  await expect(bar).toHaveCount(0)

  await mail.getByRole("button", { name: "Approve" }).click()

  // The first answer shows at its card. The run still waits for the other.
  await expect(mail).toHaveAttribute("data-approval-state", "approved")
  await expect(mail.getByText("You approved this call.")).toBeVisible()
  await expect(mail.getByRole("button")).toHaveCount(0)
  await expect(note).toHaveAttribute("data-approval-state", "pending")
  await expect(view).toHaveAttribute("data-run-state", "waiting")

  // No buttons are in view now, so the bar stands in for the open card.
  await expect(bar.getByText('Save the note "trip"?')).toBeVisible()
  await expect(
    bar.getByRole("button", { name: "Jump to step 1" })
  ).toBeVisible()
  await bar.getByRole("button", { name: "Approve" }).click()

  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  await expect(cards).toHaveCount(0)
  const answers = (await storedEvents(request, run.id)).filter(
    (event) => event.type === "approval.update"
  )
  expect(answers.map((event) => event.state)).toEqual(["approved", "approved"])
})

test("an answer that comes second shows the conflict at the step", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "ask-agent")
  const { view, transcript, cards } = await openRun(page, run.id)
  await expect(view).toHaveAttribute("data-run-state", "waiting")

  // Another screen approves while the answer of this page is on its way.
  await page.route("**/api/approvals/*", async (route) => {
    const first = await request.post(new URL(route.request().url()).pathname, {
      data: { decision: "approve" },
      headers: { origin },
    })
    expect(first.status()).toBe(200)
    await route.continue()
  })
  await cards.first().getByRole("button", { name: "Deny" }).click()

  const conflict = transcript.locator("[data-slot=step]").getByRole("alert")
  await expect(conflict).toHaveText("The approval is already approved.")
  // The page shows the answer that won: the call ran.
  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  await expect(transcript.getByText("Saved the note trip.")).toBeVisible()
  await expect(conflict).toBeVisible()
})

test("Retry from the failed step opens a new run that reuses the earlier steps", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "failing-tool")
  const { view, transcript } = await openRun(page, run.id)
  await expect(view).toHaveAttribute("data-run-state", "failed")

  const retry = page.locator("[data-slot=retry-actions]")
  await expect(retry.getByText("Tool failed", { exact: true })).toBeVisible()
  await expect(retry.getByText("A tool call failed at step 4")).toBeVisible()
  await expect(
    retry.getByText(
      "Steps 1 to 3 are kept. A retry from this step reuses them."
    )
  ).toBeVisible()
  await retry.getByRole("button", { name: "Retry from step 4" }).click()

  const retryId = await nextRunId(page, run.id)
  await expect(
    transcript.getByText(
      new RegExp(
        `^Retry of run #${run.number} from step 4 · steps 1 to 3 reused`
      )
    )
  ).toBeVisible()
  // Step 2 is the tool call of the reused steps.
  await expect(
    transcript.locator("[data-slot=step][data-step='2']").getByText("reused")
  ).toBeVisible()
  const response = await request.get(`/api/runs/${retryId}`)
  const detail = (await response.json()) as { run: { retryOf: string } }
  expect(detail.run.retryOf).toBe(run.id)
})

test("Retry from the start opens a new run that reuses no step", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "failing-tool")
  const { view, transcript } = await openRun(page, run.id)
  await expect(view).toHaveAttribute("data-run-state", "failed")

  await page
    .locator("[data-slot=retry-actions]")
    .getByRole("button", { name: "Retry from the start" })
    .click()

  const retryId = await nextRunId(page, run.id)
  await expect(
    transcript.getByText(
      new RegExp(`^Retry of run #${run.number} from the start · `)
    )
  ).toBeVisible()
  // The new run does every step again, so it fails at the same step.
  await expect(view).toHaveAttribute("data-run-state", "failed")
  await expect(transcript.getByText("reused", { exact: true })).toHaveCount(0)
  const response = await request.get(`/api/runs/${retryId}`)
  const detail = (await response.json()) as {
    run: { retryOf: string; trigger: { detail: { reusedSteps: number[] } } }
  }
  expect(detail.run.retryOf).toBe(run.id)
  expect(detail.run.trigger.detail.reusedSteps).toEqual([])
})

test("a queued steer shows in the composer, and its remove control takes it back", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "slow-tool")
  const { view, transcript } = await openRun(page, run.id)
  // The last text streams, so no model call comes that would read the steer.
  await expect(page.getByText(planStart)).toBeVisible()

  const field = page.getByRole("textbox", { name: "Steer the run" })
  await field.fill("Skip the blogs.")
  await field.press("Enter")

  const queued = page.locator("[data-slot=queued-steer]")
  await expect(queued).toHaveCount(1)
  await expect(queued).toContainText(/^Queued for step \d+/)
  await expect(queued).toContainText("Skip the blogs.")
  await expect(field).toHaveValue("")
  // The field is empty again, so the button is the stop button.
  await expect(
    page.getByRole("button", { name: "Cancel the run" })
  ).toBeVisible()

  await page.getByRole("button", { name: "Remove the queued message" }).click()

  await expect(queued).toHaveCount(0)
  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  // A removed steer never reached the model, and the transcript has no line
  // for it.
  await expect(transcript.getByText("Skip the blogs.")).toHaveCount(0)
  const events = await storedEvents(request, run.id)
  const steer = events.find((event) => event.type === "steer")
  expect(steer).toBeDefined()
  expect(
    events.some(
      (event) => event.type === "steer.remove" && event.id === steer?.id
    )
  ).toBe(true)
})

test("the pinned bar shows when the buttons leave the view, and jumps back to the step", async ({
  page,
  request,
}) => {
  await page.setViewportSize(shortWindow)
  const run = await startRun(request, "ask-agent")
  const { view, transcript, cards } = await openRun(page, run.id)
  await expect(view).toHaveAttribute("data-run-state", "waiting")

  const bar = page.locator("[data-slot=pinned-bar]")
  const approve = cards.first().getByRole("button", { name: "Approve" })
  // The transcript stays at its end, so the buttons of the card are in view.
  await expect(approve).toBeInViewport()
  await expect(bar).toHaveCount(0)

  await scrollToStart(page, transcript)

  await expect(bar).toBeVisible()
  await expect(approve).not.toBeInViewport()
  await expect(bar.getByText('Save the note "trip"?')).toBeVisible()
  await expect(bar.getByRole("button", { name: "Deny" })).toBeVisible()
  await expect(bar.getByRole("button", { name: "Approve" })).toBeVisible()

  await bar.getByRole("button", { name: "Jump to step 1" }).click()

  await expect(approve).toBeInViewport()
  await expect(bar).toHaveCount(0)

  // The bar answers too.
  await scrollToStart(page, transcript)
  await bar.getByRole("button", { name: "Approve" }).click()
  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  await expect(bar).toHaveCount(0)
})

test("a run with no valid result quotes the model, gives the fix, and offers only a new start", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "failing-tool", "no-result")
  const { view } = await openRun(page, run.id)
  await expect(view).toHaveAttribute("data-run-state", "failed")

  const card = page.locator("[data-slot=retry-actions]")
  await expect(card).toHaveAttribute("data-failure-kind", "result")
  await expect(card.getByText("No valid result", { exact: true })).toBeVisible()
  await expect(
    card.getByText("The agent could not give a result that fits its schema")
  ).toBeVisible()
  // The words of the model are step 1, just above the card, so the card
  // does not quote them again. The command in them is set in mono.
  await expect(card.getByText("What the agent said")).toHaveCount(0)
  await expect(
    view.locator("[data-slot=code-span]", {
      hasText: "bun run store set failing-tool feeds '[...]'",
    })
  ).toBeVisible()
  await expect(card.locator("[data-slot=fix-command] code")).toHaveText(
    "bun run store set failing-tool feeds '[...]'"
  )
  await expect(
    card.getByText(
      "A retry from step 1 sends the same input and fails again. Fix the cause, then start the run again."
    )
  ).toBeVisible()
  // The SDK code is behind the technical detail, not in the words.
  const detail = card.getByText(/error_max_structured_output_retries/)
  await expect(detail).toBeHidden()
  await card.getByRole("button", { name: "Technical detail" }).click()
  await expect(detail).toBeVisible()

  // Only the retry that can pass.
  await expect(
    card.getByRole("button", { name: /^Retry from step/ })
  ).toHaveCount(0)
  // The command names the key, so the link opens it ready to fill.
  await expect(
    card.getByRole("link", { name: "Add feeds in Store" })
  ).toHaveAttribute("href", "/agents/failing-tool?tab=store&key=feeds")

  // The run list shows the words of the model and the kind.
  await page.goto("/agents/failing-tool")
  const entry = page.locator(`[data-run='${run.id}']`)
  await expect(entry).toContainText("The feeds key is empty")
  await expect(entry).toContainText("No valid result")
  const box = page.locator("[data-feed-open=failed]").filter({
    hasText: "Fix the cause, then start the run again.",
  })
  await expect(
    box.getByRole("button", { name: "Retry from the start" })
  ).toBeVisible()
  await expect(
    box.getByRole("button", { name: /^Retry from step/ })
  ).toHaveCount(0)
})

test("the pinned bar of a failed run retries from the failed step", async ({
  page,
  request,
}) => {
  await page.setViewportSize(shortWindow)
  const run = await startRun(request, "failing-tool")
  const { view, transcript } = await openRun(page, run.id)
  await expect(view).toHaveAttribute("data-run-state", "failed")

  const bar = page.locator("[data-slot=pinned-bar]")
  const inline = page
    .locator("[data-slot=retry-actions]")
    .getByRole("button", { name: "Retry from step 4" })
  await expect(inline).toBeInViewport()
  await expect(bar).toHaveCount(0)

  await scrollToStart(page, transcript)

  await expect(bar).toBeVisible()
  await expect(bar.getByText("The run failed at step 4")).toBeVisible()
  await expect(bar.getByText("Steps 1 to 3 are kept.")).toBeVisible()
  await expect(
    bar.getByRole("button", { name: "Jump to step 4" })
  ).toBeVisible()
  await bar.getByRole("button", { name: "Retry from step 4" }).click()

  await nextRunId(page, run.id)
  await expect(
    transcript.getByText(
      new RegExp(`^Retry of run #${run.number} from step 4 · `)
    )
  ).toBeVisible()
})

test("the pinned bar sends the note of the composer too", async ({
  page,
  request,
}) => {
  await page.setViewportSize(shortWindow)
  const run = await startRun(request, "ask-agent")
  const { view, transcript } = await openRun(page, run.id)
  await expect(view).toHaveAttribute("data-run-state", "waiting")
  await page
    .getByRole("textbox", { name: "Note for your answer" })
    .fill(denyNote)
  await scrollToStart(page, transcript)
  const bar = page.locator("[data-slot=pinned-bar]")
  await bar.getByRole("button", { name: "Deny" }).click()
  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  const answer = (await storedEvents(request, run.id)).find(
    (event) => event.type === "approval.update"
  )
  expect(answer).toMatchObject({ state: "denied", note: denyNote })
})

test("Deny and Approve sit on one row at 390 px", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const run = await startRun(request, "ask-agent")
  const { view, cards } = await openRun(page, run.id)
  await expect(view).toHaveAttribute("data-run-state", "waiting")
  const deny = await cards
    .first()
    .getByRole("button", { name: "Deny" })
    .boundingBox()
  const approve = await cards
    .first()
    .getByRole("button", { name: "Approve" })
    .boundingBox()
  expect(deny).not.toBeNull()
  expect(approve).not.toBeNull()
  expect(Math.abs((deny?.y ?? 0) - (approve?.y ?? 99))).toBeLessThan(2)
})

test("the composer clears after an answer, while the run still waits", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "ask-agent", "two")
  const { view, cards } = await openRun(page, run.id)
  await expect(cards).toHaveCount(2)
  const composer = page.getByRole("textbox", { name: "Note for your answer" })
  await composer.fill(denyNote)
  await cards.nth(0).getByRole("button", { name: "Approve" }).click()
  await expect(cards.nth(0)).toHaveAttribute("data-approval-state", "approved")
  await expect(view).toHaveAttribute("data-run-state", "waiting")
  await expect(composer).toHaveValue("")
})
