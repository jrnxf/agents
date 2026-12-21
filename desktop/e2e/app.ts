// Starts the built shell for a hidden Electron check: the window never
// shows, the app has no Dock icon, and the data folder is new. Each spec
// file starts one app and keeps it for its tests.
//
// AGENTS_DESKTOP_APP runs the checks on a package in place of the dev build:
// the path of the executable in the `.app` (desktop/scripts/package.ts), as
// `build/desktop/Agents-darwin-arm64/Agents.app/Contents/MacOS/Agents`.

import {
  _electron,
  type ElectronApplication,
  type Page,
} from "@playwright/test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { electronBinary } from "../scripts/electron-binary"

const desktop = join(import.meta.dirname, "..")

export type HiddenApp = {
  app: ElectronApplication
  /** The window, on the app origin. */
  page: Page
  /** The lines that the main process wrote. */
  logs: string[]
  /** Quits the app and removes its data folder. */
  close(): Promise<void>
}

/**
 * Starts the app. `env` adds to the environment, such as the socket of a
 * fake runner. `beforeWindow` runs in the main process before the window
 * is read, such as a stub of `shell.openExternal`.
 */
export async function startHiddenApp(
  options: {
    env?: Record<string, string>
    beforeWindow?: (app: ElectronApplication) => Promise<void>
  } = {},
): Promise<HiddenApp> {
  const dataDir = await mkdtemp(join(tmpdir(), "agents-desktop-"))
  const packaged = process.env.AGENTS_DESKTOP_APP
  const app = await _electron.launch({
    ...(packaged === undefined || packaged === ""
      ? { executablePath: await electronBinary(), args: [desktop] }
      : { executablePath: packaged, args: [] }),
    env: {
      ...process.env,
      AGENTS_DESKTOP_HIDDEN: "1",
      AGENTS_DESKTOP_DATA: dataDir,
      // No check reaches the real runner of the Mac: with no fake runner,
      // the bridge points at a socket that does not exist.
      AGENTS_DESKTOP_RUNNER_SOCKET: join(dataDir, "no-runner.sock"),
      ...options.env,
    },
  })
  const logs: string[] = []
  for (const stream of [app.process().stdout, app.process().stderr]) {
    stream?.on("data", (chunk: Buffer) =>
      logs.push(...String(chunk).split("\n")),
    )
  }
  try {
    await options.beforeWindow?.(app)
  } catch (error) {
    // The caller gets no handle to close, so the app must not outlive it.
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
    throw error
  }
  const page = await app.firstWindow()
  await page.waitForURL("app://app/**")
  return {
    app,
    page,
    logs,
    async close() {
      // Playwright waits for the Electron process to exit. Under load it
      // can linger past the hook timeout after the window is already gone.
      // Give it a grace period only once the renderer has closed.
      const child = app.process()
      let timer: ReturnType<typeof setTimeout> | undefined
      const onClose = () => {
        timer = setTimeout(() => {
          if (child.exitCode !== null || child.signalCode !== null) return
          console.warn("Stopping hidden Electron after its window closed.")
          child.kill("SIGKILL")
        }, 5000)
      }
      page.once("close", onClose)
      try {
        await app.close()
      } finally {
        page.off("close", onClose)
        clearTimeout(timer)
      }
      await rm(dataDir, { recursive: true, force: true })
    },
  }
}
