// The hidden Electron check of the update of the app (desktop shell spec
// 5.21, issue 14), on the fake feed. Value score: 70. A restart to update
// must quit the app only: a restart that stopped the runner would cut each
// turn that runs. And the foot row is the one place in the window where the
// owner sees an update.

import { expect, test } from "@playwright/test"
import { request } from "node:http"

import { fromThreadList, startFakeRunner } from "../test/fake-runner"
import { startHiddenApp } from "./app"

/** The status of `GET /v1/info` on the socket of a runner. */
function info(socketPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const sent = request(
      { socketPath, path: "/v1/info", method: "GET" },
      (answer) => {
        answer.resume()
        resolve(answer.statusCode ?? 0)
      },
    )
    sent.on("error", reject)
    sent.end()
  })
}

test("the foot shows no update row while no update is ready", async () => {
  const hidden = await startHiddenApp({
    env: { AGENTS_DESKTOP_UPDATE_FEED: "fake:downloading" },
  })
  try {
    const { page } = hidden
    await expect(page.locator('[data-slot="workspace-row"]')).toBeVisible()
    expect(
      await page.evaluate(() =>
        (
          window as unknown as {
            agentsShell: { getUpdate(): Promise<{ state: string }> }
          }
        ).agentsShell.getUpdate(),
      ),
    ).toEqual({ state: "downloading" })
    await expect(page.locator('[data-slot="update-row"]')).toHaveCount(0)
  } finally {
    await hidden.close()
  }
})

test("a restart to update quits the app and leaves the runner running", async () => {
  const runner = await startFakeRunner()
  const hidden = await startHiddenApp({
    env: {
      AGENTS_DESKTOP_RUNNER_SOCKET: runner.path,
      AGENTS_DESKTOP_UPDATE_FEED: "fake:ready",
    },
  })
  try {
    const { app, page, logs } = hidden
    const row = page.locator('[data-slot="update-row"]')
    await expect(row).toHaveText("Restart to update")
    // The window reads the runner before the restart.
    await expect
      .poll(() => runner.requests.filter(fromThreadList).length)
      .toBeGreaterThan(0)

    const exited = new Promise((resolve) => app.process().once("exit", resolve))
    await row.click()
    await exited
    expect(logs.some((line) => line.includes("[update] restart to"))).toBe(true)

    // The list stream of the window closes with the window. Each request
    // that closed came from the window (its client sends the protocol
    // version), so the app stopped nothing else.
    await expect
      .poll(() =>
        runner.closed.some(
          (closed) =>
            closed.path === "/v1/threads/events" && fromThreadList(closed),
        ),
      )
      .toBe(true)
    expect(
      runner.closed.filter(
        (closed) => closed.headers["protocol-version"] === undefined,
      ),
    ).toEqual([])
    // The runner still answers.
    expect(await info(runner.path)).toBe(200)
  } finally {
    await hidden.close().catch(() => {})
    await runner.stop()
  }
})
