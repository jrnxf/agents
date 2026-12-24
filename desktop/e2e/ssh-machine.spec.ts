// The hidden Electron check of "Add a machine over SSH" (desktop shell spec
// 5.26, issue 19). Value score: 70. The add crosses the sheet, the calls and
// the step events of the preload, the main process, ssh with its askpass,
// the scripts on the host and the real `start --json` of the runner. Each
// unit test sees one of them. The bugs: a trust that does not reach
// known_hosts, steps that never show, a card that does not come back after
// a restart. The fake ssh (desktop/test/fake-ssh.ts) runs the scripts on
// this machine, in a temp home.

import { expect, test } from "@playwright/test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { FAKE_FINGERPRINT, startFakeSsh, type FakeSsh } from "../test/fake-ssh"
import { startHiddenApp, type HiddenApp } from "./app"

let fake: FakeSsh
let data: string
let hidden: HiddenApp | null = null

test.beforeAll(() => {
  fake = startFakeSsh()
  // One data folder for both runs of the app, so the list survives a restart.
  data = mkdtempSync(join(tmpdir(), "agents-desktop-ssh-"))
})

test.afterAll(async () => {
  await hidden?.close()
  fake?.stop()
  if (data !== undefined) rmSync(data, { recursive: true, force: true })
})

const start = () =>
  startHiddenApp({
    env: { AGENTS_DESKTOP_SSH: fake.ssh, AGENTS_DESKTOP_DATA: data },
  })

test("a new host is trusted, gets a runner, and keeps its card after a restart", async () => {
  test.setTimeout(120_000)
  hidden = await start()
  let { page } = hidden
  await page.goto("app://app/machines")
  await page.locator('[data-slot="add-ssh-machine"]').click()
  const sheet = page.locator('[data-slot="ssh-machine-sheet"]')
  await sheet.getByRole("textbox", { name: "Host" }).fill("dev@build-box")
  await sheet.getByRole("button", { name: "Connect" }).click()

  // ssh does not know the host: the sheet shows the fingerprint and waits.
  const trust = sheet.locator('[data-slot="ssh-trust"]')
  await expect(trust.locator('[data-slot="ssh-fingerprint"]')).toHaveText(
    FAKE_FINGERPRINT,
  )
  expect(fake.knownHosts()).toEqual([])
  await trust.getByRole("button", { name: "Trust and connect" }).click()

  await expect(sheet.locator('[data-slot="ssh-done"]')).toContainText(
    "build-box is ready",
    { timeout: 60_000 },
  )
  await expect(sheet.locator('li[data-state="done"]')).toHaveCount(4)
  // Only the step event of the check carries what the host has.
  await expect(sheet.locator('li[data-step="check"]')).toContainText(
    /(macOS|Linux) \S+ · /,
  )
  expect(fake.knownHosts()).toEqual(["dev@build-box"])
  expect(fake.runnerPid()).not.toBeNull()
  await sheet.getByRole("button", { name: "Done" }).click()

  const card = page.locator(
    '[data-machine="remote"][data-host="dev@build-box"]',
  )
  await expect(card.locator('[data-slot="machine-state"]')).toHaveText(
    "Runner up",
  )

  await hidden.close()
  hidden = await start()
  ;({ page } = hidden)
  await page.goto("app://app/machines")
  await expect(
    page
      .locator('[data-machine="remote"][data-host="dev@build-box"]')
      .locator('[data-slot="machine-state"]'),
  ).toHaveText("Runner up")
})
