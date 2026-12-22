import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test"

import { sharedState } from "./support/session"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL, storageState: sharedState() })

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

// What the fixture agents play is in scripts/fake-service.ts:
// - `ask-agent` asks before it saves the note "trip". With the input "two" it
//   asks for two calls in one turn.
// - `failing-tool` fails at step 4, and steps 1 to 3 are the ones to reuse.
// The note of the recorded denial (tests/fixtures/sdk/defer-deny.resume).
const denyNote = "not now, the trip is cancelled."

type Started = { id: string; number: number }

async function startRun(
  request: APIRequestContext,
  agentId: string,
  input?: string,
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
  runId: string,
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
const shortWindow = { width: 1280, height: 420 }

type Screen = { view: Locator; transcript: Locator; cards: Locator }

async function openRun(page: Page, runId: string): Promise<Screen> {
  await page.goto(`/runs/${runId}`)
  return {
    // :visible, as a new run of the thread loads behind the shown one.
    view: page.locator("[data-slot=run-view]:visible"),
    transcript: page.getByLabel("Run transcript"),
    cards: page.locator("[data-slot=approval-card]"),
  }
}

// The run of the page, once it is not the run that the test opened. A retry
// is in the thread of its run, so the page opens the thread of that run.
async function nextRunId(page: Page, from: string): Promise<string> {
  await expect(page).toHaveURL(new RegExp(`/threads/${from}$`))
  // The new run loads behind the shown one until it can show.
  const view = page.locator("[data-slot=run-view]:visible")
  await expect(view).not.toHaveAttribute("data-run-id", from)
  return (await view.getAttribute("data-run-id")) ?? ""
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
    card.getByText("Writes a note to the notes of the owner."),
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
  // The call ran, and the model wrote its answer. This page watched the run
  // live, so the work stays open at the end and nothing moves. (A click on
  // its header closed it, and the click on the row below won only while the
  // close animation ran: on a busy machine the row was hidden first.) The
  // newest call keeps its own row, which says who approved the call, and it
  // opens to the output.
  await expect(
    transcript.locator("[data-slot=chain-of-thought]"),
  ).toHaveAttribute("data-open")
  const step = transcript.locator("[data-slot=step][data-step='1']")
  await expect(step).toContainText("approved by you")
  await step.getByText("demo.save_note").click()
  await expect(transcript.getByText("Saved the note trip.")).toBeVisible()
  const answerText = transcript.locator("[data-slot=turn-text]")
  await expect(answerText.getByText(/^I saved the note "trip"/)).toBeVisible()
  const answer = (await storedEvents(request, run.id)).find(
    (event) => event.type === "approval.update",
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
    (event) => event.type === "approval.update",
  )
  expect(answer).toMatchObject({ state: "denied", note: denyNote })

  // The step says that the owner denied the call, and it opens to what the
  // model got: the denial with the note. This page watched the run live, so
  // the work stays open at the end, and the newest call keeps its own row.
  await expect(
    transcript.locator("[data-slot=chain-of-thought]"),
  ).toHaveAttribute("data-open")
  const step = transcript.locator("[data-slot=step][data-step='1']")
  await expect(step).toContainText("Denied demo.save_note")
  await expect(step.getByText("denied by you")).toBeVisible()
  await step.getByText("Denied demo.save_note").click()
  await expect(step.getByText(new RegExp(denyNote))).toBeVisible()
  await expect(
    transcript
      .locator("[data-slot=turn-text]")
      .getByText(/^I couldn't save the "trip" note/),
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
    note.getByRole("button", { name: "Approve" }),
  ).not.toBeInViewport()
  await expect(bar).toHaveCount(0)

  // The note of the composer goes with the first answer, so the composer is
  // empty again while the run still waits.
  const composer = page.getByRole("textbox", { name: "Note for your answer" })
  await composer.fill(denyNote)
  await mail.getByRole("button", { name: "Approve" }).click()

  // The first answer shows at its card. The run still waits for the other.
  await expect(composer).toHaveValue("")
  await expect(mail).toHaveAttribute("data-approval-state", "approved")
  await expect(mail.getByText("You approved this call.")).toBeVisible()
  await expect(mail.getByRole("button")).toHaveCount(0)
  await expect(note).toHaveAttribute("data-approval-state", "pending")
  await expect(view).toHaveAttribute("data-run-state", "waiting")

  // No buttons are in view now, so the bar points to the open card. The
  // answer stays at the card: the bar brings it back into view.
  await expect(bar.getByText('Save the note "trip"?')).toBeVisible()
  await expect(bar.getByRole("button", { name: "Approve" })).toHaveCount(0)
  await bar.click()
  await expect(note.getByRole("button", { name: "Approve" })).toBeInViewport()
  await expect(bar).toHaveCount(0)
  await note.getByRole("button", { name: "Approve" }).click()

  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  await expect(cards).toHaveCount(0)
  const answers = (await storedEvents(request, run.id)).filter(
    (event) => event.type === "approval.update",
  )
  expect(answers.map((event) => event.state)).toEqual(["approved", "approved"])
})

test("Retry from the failed step opens a new run that reuses the earlier steps", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "failing-tool")
  const { view, transcript } = await openRun(page, run.id)
  await expect(view).toHaveAttribute("data-run-state", "failed")

  // One card says where the run stopped and which call failed, and offers
  // both retries.
  const fix = page.locator("[data-slot=fix-card]")
  await expect(fix).toHaveCount(1)
  await expect(fix.getByText("The run stopped at step 4")).toBeVisible()
  await expect(fix).toContainText("failed, so the agent could not go on.")
  await expect(fix.getByText("Retry from step 4.")).toBeVisible()
  await expect(
    fix.getByRole("button", { name: "Retry from the start" }),
  ).toBeVisible()
  await fix.getByRole("button", { name: "Retry from step 4" }).click()

  const retryId = await nextRunId(page, run.id)
  await expect(
    transcript.getByText(
      new RegExp(
        `^Retry of run #${run.number} from step 4 · steps 1 to 3 reused`,
      ),
    ),
  ).toBeVisible()
  // The chat shows the failed run above the retry, so the reused steps show
  // once, as its history, above the marker.
  const earlier = transcript.getByRole("button", {
    name: /^Worked .* 4 steps$/,
  })
  await expect(earlier).toBeVisible()
  const marker = transcript.getByRole("link", {
    name: new RegExp(`^Retry of run #${run.number} from step 4`),
  })
  const after = await marker.elementHandle()
  if (after === null) throw new Error("the retry marker has no element")
  expect(
    await earlier.evaluate(
      (turn, node) =>
        (turn.compareDocumentPosition(node) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
        0,
      after,
    ),
  ).toBe(true)
  const response = await request.get(`/api/runs/${retryId}`)
  const detail = (await response.json()) as { run: { retryOf: string } }
  expect(detail.run.retryOf).toBe(run.id)
})
