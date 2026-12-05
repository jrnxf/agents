import { join } from "node:path"

import { expect, test } from "@playwright/test"

import { createFakeSandbox, type Sandbox } from "../platform/sandbox"
import {
  startFakeService,
  workspaceResult,
  type FakeService,
} from "../scripts/fake-service"
import { answerWorkspaceCommand } from "../tests/fixtures/workspace-repo"
import { delayMs, deltaDelayMs, recording } from "./support/service"

// A run with a workspace as the owner sees it (M4 10): a command that runs
// shows its output as it comes, an edit shows its diff, and the end card
// links the pull request. The approval of `pr.open`, with its list of changed
// files, joins this flow when that tool is there.
//
// The fake sandbox answers each command at once, but not `bun test`. That one
// runs until the test ends it, so the test decides what it has printed.
let printed = ""
let testRun: { runId: string; callId: string; command: string } | undefined
const fake = createFakeSandbox({
  script: (call) => {
    if (!call.command.endsWith("\nbun test")) {
      return answerWorkspaceCommand(call.command)
    }
    testRun = call
    return { state: "running" }
  },
})
const sandbox: Sandbox = {
  ...fake,
  async status(runId, callId) {
    const status = await fake.status(runId, callId)
    return status.state === "running" ? { ...status, output: printed } : status
  },
}

// Ends `bun test` one time. A test that failed leaves the command running, and
// the stop of the service would wait for it.
function endTestRun() {
  if (testRun === undefined) return
  const { runId, callId, command } = testRun
  testRun = undefined
  fake.finish(runId, callId, 1, answerWorkspaceCommand(command).output)
}

// Only this service has a sandbox, so only it has the workspace agent.
let service: FakeService

test.beforeAll(async () => {
  service = await startFakeService({
    recording,
    delayMs,
    deltaDelayMs,
    sandbox,
    staticDir: join(import.meta.dirname, "../web/dist"),
  })
})

test.afterAll(async () => {
  endTestRun()
  await service.stop()
})

test("a workspace run shows its command live, its edit and its pull request", async ({
  page,
  request,
}) => {
  // The service accepts a state change only with its own Origin.
  const response = await request.post(`${service.url}/api/runs`, {
    data: { agentId: "workspace-agent" },
    headers: { origin: new URL(service.url).origin },
  })
  expect(response.status()).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }
  await page.goto(`${service.url}/runs/${run.id}`)

  const command = page
    .locator("[data-slot=terminal-block]")
    .filter({ hasText: "$ bun test" })
  await expect(command).toHaveAttribute("data-end", "running")
  // Each line shows while the command still runs.
  for (const line of [
    "src/greet.test.ts:",
    "error: expect(received).toBe(expected)",
  ]) {
    await expect(command).not.toContainText(line)
    printed += `${line}\n`
    await expect(command).toContainText(line)
    await expect(command).toHaveAttribute("data-end", "running")
  }

  endTestRun()

  const card = page.locator("[data-slot=result-card]")
  await expect(card.getByRole("link", { name: "Open PR #7" })).toHaveAttribute(
    "href",
    workspaceResult.url
  )
  await expect(page.locator("[data-slot=run-view]")).toHaveAttribute(
    "data-run-state",
    "succeeded"
  )

  const edit = page.locator("[data-slot=step]").filter({ hasText: "fs.edit" })
  await edit.getByRole("button", { name: /fs\.edit/ }).click()
  const diff = edit.locator("[data-slot=diff-block]")
  await expect(diff).toContainText("src/greet.ts")
  await expect(diff.locator("[data-variant=removed]")).toHaveText(
    "return `Hello, ${name}.`"
  )
  await expect(diff.locator("[data-variant=added]")).toHaveText(
    "return `Hi, ${name}.`"
  )
})
