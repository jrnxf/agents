import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
// The phone approval screen is laid out for a phone that is 390 px wide.
test.use({ baseURL, viewport: { width: 390, height: 844 } })

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

// What the fixture agents play is in scripts/fake-service.ts:
// - `ask-agent` asks before it saves the note "trip". With the input "two" it
//   asks for two calls in one turn.
// - `failing-tool` fails at step 4, so its run never waits for the owner.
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

type Stored = { seq: number; type: string; state?: string; note?: string }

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

async function answers(request: APIRequestContext, runId: string) {
  return (await storedEvents(request, runId))
    .filter((event) => event.type === "approval.update")
    .map(({ state, note }) => ({ state, note }))
}

function screenOf(page: Page) {
  const screen = page.locator("[data-screen=approve]")
  return {
    screen,
    dock: screen.locator("[data-slot=phone-dock]"),
    runView: screen.locator("[data-slot=run-view]"),
  }
}

async function openApproval(page: Page, runId: string) {
  await page.goto(`/approve/${runId}`)
  return screenOf(page)
}

test("the screen shows the call at 390 px, and Approve changes it to the run view", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "ask-agent")
  const { screen, dock, runView } = await openApproval(page, run.id)

  // The question, the agent, the run and the tool.
  await expect(
    screen.getByRole("heading", { name: 'Save the note "trip"?' })
  ).toBeVisible()
  await expect(screen.locator("[data-status=waiting]")).toHaveText(
    "Waiting for approval"
  )
  await expect(
    screen.getByText(
      `ask-agent run #${run.number} wants to call demo.save_note`
    )
  ).toBeVisible()
  // The effect in plain words, and the reason of the agent.
  const effect = screen.getByRole("list", { name: "What it will do" })
  await expect(effect.getByRole("listitem")).toHaveText([
    "Writes a note to the notes of the owner.",
  ])
  await expect(screen.getByText("Why the agent asks")).toBeVisible()
  await expect(
    screen.getByText(/^"User asked me to save a note titled "trip"/)
  ).toBeVisible()
  // The fields, and the start of the body.
  await expect(screen.getByRole("term")).toHaveText(["Title", "Body"])
  await expect(screen.getByRole("definition")).toHaveText([
    "trip",
    "pack the tent",
  ])

  // The note and the two buttons sit at the bottom of the screen.
  const note = dock.getByRole("textbox", { name: "Note for the agent" })
  const deny = dock.getByRole("button", { name: "Deny" })
  const approve = dock.getByRole("button", { name: "Approve" })
  await expect(note).toBeInViewport({ ratio: 1 })
  await expect(deny).toBeInViewport({ ratio: 1 })
  await expect(approve).toBeInViewport({ ratio: 1 })
  await expect(dock.getByText("The run waits until you answer.")).toBeVisible()
  const dockBox = await dock.boundingBox()
  const approveBox = await approve.boundingBox()
  const denyBox = await deny.boundingBox()
  expect(dockBox).not.toBeNull()
  expect(approveBox).not.toBeNull()
  expect(denyBox).not.toBeNull()
  // The dock ends at the bottom edge, and Approve is at the right of Deny.
  expect(Math.round((dockBox?.y ?? 0) + (dockBox?.height ?? 0))).toBe(844)
  expect(approveBox?.x ?? 0).toBeGreaterThan(denyBox?.x ?? 0)
  // A thumb needs a tall button.
  expect(approveBox?.height ?? 0).toBeGreaterThanOrEqual(44)
  // The screen has no sidebar, and nothing is wider than the phone.
  await expect(page.locator("[data-slot=sidebar]")).toHaveCount(0)
  expect(
    await page.locator("html").evaluate((root) => root.scrollWidth)
  ).toBeLessThanOrEqual(390)

  await approve.click()

  // The same screen is now the run view, and the run goes on.
  await expect(runView).toBeVisible()
  await expect(runView).toHaveAttribute("data-run-state", "succeeded")
  await expect(dock).toHaveCount(0)
  // The call ran, and the model wrote its answer. At this width the step
  // line has no room for the result of the call.
  await expect(runView.getByText(/^I saved the note "trip"/)).toBeVisible()
  await expect(page.locator("[data-slot=sidebar]")).toHaveCount(0)
  expect(await answers(request, run.id)).toEqual([
    { state: "approved", note: null },
  ])
})

test("Deny sends the note with the answer, and the screen changes to the run view", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "ask-agent")
  const { dock, runView } = await openApproval(page, run.id)

  await dock.getByRole("textbox", { name: "Note for the agent" }).fill(denyNote)
  await dock.getByRole("button", { name: "Deny" }).click()

  await expect(runView).toHaveAttribute("data-run-state", "succeeded")
  await expect(
    runView.locator("[data-slot=step][data-step='1']")
  ).toContainText("Denied demo.save_note")
  expect(await answers(request, run.id)).toEqual([
    { state: "denied", note: denyNote },
  ])
})

test("two calls of one turn show one after the other", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "ask-agent", "two")
  const { screen, dock, runView } = await openApproval(page, run.id)

  await expect(
    screen.getByRole("heading", { name: 'Save the note "trip"?' })
  ).toBeVisible()
  await expect(screen.locator("[data-status=waiting]")).toHaveText(
    "Waiting for approval, 1 of 2"
  )
  const note = dock.getByRole("textbox", { name: "Note for the agent" })
  await note.fill("A note for the first call.")
  await dock.getByRole("button", { name: "Approve" }).click()

  // The second call takes the place of the first. Its note starts empty.
  await expect(
    screen.getByRole("heading", { name: "Send a mail to crew@example.com?" })
  ).toBeVisible()
  await expect(screen.locator("[data-status=waiting]")).toHaveText(
    "Waiting for approval, 2 of 2"
  )
  await expect(screen.getByRole("term")).toHaveText(["To", "Subject"])
  await expect(screen.getByRole("definition")).toHaveText([
    "crew@example.com",
    "trip",
  ])
  await expect(note).toHaveValue("")
  await expect(runView).toHaveCount(0)
  await dock.getByRole("button", { name: "Approve" }).click()

  // The run goes on after the last answer.
  await expect(runView).toHaveAttribute("data-run-state", "succeeded")
  expect(await answers(request, run.id)).toEqual([
    { state: "approved", note: "A note for the first call." },
    { state: "approved", note: null },
  ])
})

test("an answer that comes second shows the conflict, with a link to the run", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "ask-agent")
  const { screen, dock, runView } = await openApproval(page, run.id)
  await expect(dock.getByRole("button", { name: "Deny" })).toBeEnabled()

  // Another screen approves while the answer of this page is on its way.
  await page.route("**/api/approvals/*", async (route) => {
    const first = await request.post(new URL(route.request().url()).pathname, {
      data: { decision: "approve" },
      headers: { origin },
    })
    expect(first.status()).toBe(200)
    await route.continue()
  })
  await dock.getByRole("button", { name: "Deny" }).click()

  await expect(screen.getByRole("alert")).toHaveText(
    "The approval is already approved."
  )
  // The answer of this page did not count, so the screen stays, with no
  // buttons and with the way to the run.
  await expect(dock).toHaveCount(0)
  await expect(runView).toHaveCount(0)
  await expect(
    screen.getByRole("heading", { name: "Nothing waits for you" })
  ).toBeVisible()
  await screen.getByRole("link", { name: "Open the run" }).click()
  await expect(page).toHaveURL(new RegExp(`/runs/${run.id}$`))
  await expect(page.locator("[data-slot=run-view]")).toHaveAttribute(
    "data-run-state",
    "succeeded"
  )
})

test("a run with no open approval says that nothing waits, with a link to the run", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "failing-tool")
  const { screen, dock } = await openApproval(page, run.id)

  await expect(
    screen.getByRole("heading", { name: "Nothing waits for you" })
  ).toBeVisible()
  await expect(
    screen.getByText(`failing-tool run #${run.number} has no open approval.`)
  ).toBeVisible()
  await expect(screen.locator("[data-status=failed]")).toBeVisible()
  await expect(dock).toHaveCount(0)
  await expect(screen.getByRole("alert")).toHaveCount(0)
  await expect(
    screen.getByRole("link", { name: "Open the run" })
  ).toHaveAttribute("href", `/runs/${run.id}`)
})

test("an unknown run id says that the run was not found", async ({ page }) => {
  const { screen, dock } = await openApproval(
    page,
    "00000000-0000-4000-8000-000000000000"
  )
  await expect(
    screen.getByRole("heading", { name: "This run was not found" })
  ).toBeVisible()
  await expect(dock).toHaveCount(0)
  await expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute(
    "href",
    "/"
  )
})

test("the screen says that it loads until the run is there", async ({
  page,
  request,
}) => {
  const run = await startRun(request, "ask-agent")
  // The run row waits here until the test lets it go.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(`**/api/runs/${run.id}`, async (route) => {
    await held
    await route.continue()
  })
  const { screen, dock } = await openApproval(page, run.id)

  await expect(screen.getByRole("status")).toHaveText("Loading the approval.")
  await expect(dock).toHaveCount(0)
  release()

  await expect(
    screen.getByRole("heading", { name: 'Save the note "trip"?' })
  ).toBeVisible()
  await expect(dock.getByRole("button", { name: "Approve" })).toBeEnabled()
})
