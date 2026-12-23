// A shell test file that skips electron.reset() before start(). Bun finds no
// test in a *.fixture.ts file on its own: only desktop/test/isolation.test.ts
// runs it, beside its twin, in one run of the test script.

import { afterAll, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { installElectron } from "../electron-mock"

installElectron()
const { start } = await import("../../main/shell")

const dataDir = await mkdtemp(join(tmpdir(), "desktop-isolation-"))

afterAll(async () => {
  await rm(dataDir, { recursive: true, force: true })
})

test("a shell test file starts the shell with no reset", async () => {
  // A file that ran before this one in the same global left this mark.
  const marks = globalThis as { shellFixtureRan?: boolean }
  expect(marks.shellFixtureRan).toBeUndefined()
  marks.shellFixtureRan = true
  await start({ webRoot: dataDir, preload: "/p.cjs", dataDir, hidden: true })
})
