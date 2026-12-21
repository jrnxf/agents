// The runner of this Mac, as the shell drives it (desktop shell spec 5.5,
// 5.6 and 5.14, issue 15). The functions of runner issue 07
// (`runner/launchd/`) install, start, stop, remove, watch and update the
// launch agent. The shell runs no `launchctl` of its own: it calls them, and
// turns what they report into the reasons of the bridge (runner-watch.ts)
// and the runner update state of the preload.
//
// Only a package drives the launch agent: it carries the runner binary
// (desktop/scripts/package.ts). A dev build, and any check that points the
// bridge at a fake runner (AGENTS_DESKTOP_RUNNER_SOCKET), call none of these
// functions, so no check can load the launch agent of the Mac.

import {
  defaultLogFolder,
  LOG_FILE,
  makeLaunchAgent,
  type AgentStatus,
  type LaunchAgent,
  type RemovedFlag,
  type UpdateResult,
} from "@jrnxf/agents/runner/launchd"
import { app, shell } from "electron"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { channelOf, type RunnerUpdateState } from "../contract"
import { APP_ID } from "../identity"
import { RUNNER_SOCKET, runnerSocket } from "./bridge"
import { type Feature } from "./feature"
import { runnerWatch, type RunnerWatch } from "./runner-watch"

/** The one state of the runner socket: the bridge and this feature share it. */
export const shellRunnerWatch: RunnerWatch = runnerWatch()

/** The runner binary in the Resources folder of a package. */
export const BUNDLED_RUNNER = ["runner", "agents-runner"] as const

/** The file of the shell that keeps "the owner removed the runner". */
export const REMOVED_FILE = "runner.json"

const NO_UPDATE: RunnerUpdateState = { state: "none" }

export type RunnerControl = {
  /** At each start of the app: `ensure()`, `watch()`, then the update. */
  boot(): Promise<void>
  start(): Promise<void>
  stop(): Promise<void>
  remove(): Promise<void>
  /** The ask of the owner: the update stops its wait for the turns. */
  updateNow(): void
  update(): RunnerUpdateState
}

export type RunnerControlOptions = {
  /** Null in a build with no runner binary: each call does nothing. */
  agent: LaunchAgent | null
  removed: RemovedFlag
  watch: RunnerWatch
  /** Each change of the runner update state, for the window. */
  onUpdate(state: RunnerUpdateState): void
}

/** No Electron here, so a test drives it with a fake of `runner/launchd/`. */
export function runnerControl(options: RunnerControlOptions): RunnerControl {
  const { agent, removed, watch } = options
  /**
   * The act of the owner or of the update that runs now. While a stop or a
   * remove runs, its own reason stands, and its end sets the next one.
   * While the update restarts the runner, a `starting` stays `updating`.
   */
  let act: "stopping" | "updating" | null = null
  let watching = false
  let update: RunnerUpdateState = NO_UPDATE
  let asked: (() => void) | null = null

  function downReason() {
    return removed.get() ? "removed" : "not-running"
  }

  function show(status: AgentStatus) {
    if (act === "stopping") return
    if (status === "up") watch.set(null)
    else if (status === "starting") {
      if (act !== "updating") watch.set("starting")
    } else watch.set(downReason())
  }

  function follow(agent: LaunchAgent) {
    if (watching) return
    watching = true
    agent.watch(show)
  }

  function setUpdate(next: RunnerUpdateState) {
    update = next
    options.onUpdate(next)
  }

  function afterUpdate(result: UpdateResult) {
    if (result === "up" || result === "current") watch.set(null)
    else if (result === "starting") watch.set("starting")
    else watch.set(downReason())
  }

  async function runUpdate(agent: LaunchAgent) {
    const ask = Promise.withResolvers<void>()
    asked = ask.resolve
    try {
      const result = await agent.update({
        asked: ask.promise,
        onPhase(phase) {
          if (phase === "waiting") {
            setUpdate({ state: "waiting-for-turns" })
            return
          }
          act ??= "updating"
          if (act === "updating") watch.set("updating")
          setUpdate({ state: "updating" })
        },
      })
      console.log(`[runner] update: ${result}`)
      if (act === "updating") afterUpdate(result)
    } catch (error) {
      console.error("[runner] the update failed.", error)
      if (act === "updating") watch.set(downReason())
    } finally {
      if (act === "updating") act = null
      if (asked === ask.resolve) asked = null
      setUpdate(NO_UPDATE)
    }
  }

  return {
    async boot() {
      if (agent === null) return
      // The owner removed the runner: no `ensure()`, no update, no watch
      // until the owner installs it again (runner issue 07, item 4).
      if (removed.get()) {
        watch.set("removed")
        return
      }
      watch.set("starting")
      try {
        show(await agent.ensure())
      } catch (error) {
        console.error("[runner] could not start the runner.", error)
        watch.set(downReason())
      }
      follow(agent)
      await runUpdate(agent)
    },

    async start() {
      if (agent === null) {
        console.log("[runner] this build carries no runner to start")
        return
      }
      if (act !== "stopping") watch.set("starting")
      try {
        show(await agent.start())
      } catch (error) {
        console.error("[runner] could not start the runner.", error)
        watch.set(downReason())
      }
      // A start after a remove at the last start of the app: the watch was
      // never opened. After a remove in this run, `start()` opens it again.
      follow(agent)
    },

    async stop() {
      if (agent === null) return
      act = "stopping"
      watch.set("stopping")
      try {
        await agent.stop()
      } catch (error) {
        console.error("[runner] could not stop the runner.", error)
      } finally {
        act = null
        watch.set(downReason())
      }
    },

    async remove() {
      if (agent === null) return
      act = "stopping"
      watch.set("stopping")
      try {
        await agent.uninstall()
      } catch (error) {
        // The flag stays set: the owner can remove again or start.
        console.error("[runner] could not remove the runner.", error)
      } finally {
        act = null
        watch.set(downReason())
      }
    },

    updateNow() {
      asked?.()
    },

    update: () => update,
  }
}

/** "The owner removed the runner", kept in the data folder of the shell. */
export function removedFlag(dataDir: string): RemovedFlag {
  const file = join(dataDir, REMOVED_FILE)
  return {
    get() {
      try {
        const saved = JSON.parse(readFileSync(file, "utf8")) as unknown
        return (
          typeof saved === "object" &&
          saved !== null &&
          "removed" in saved &&
          saved.removed === true
        )
      } catch {
        return false
      }
    },
    set(value) {
      writeFileSync(file, `${JSON.stringify({ removed: value })}\n`)
    },
  }
}

/**
 * The launch agent, or null when this app must not drive it: a dev build,
 * a package with no runner binary, or a check on a fake runner.
 */
function launchAgentOf(removed: RemovedFlag): LaunchAgent | null {
  if (!app.isPackaged || runnerSocket() !== RUNNER_SOCKET) return null
  const bundled = join(process.resourcesPath, ...BUNDLED_RUNNER)
  if (!existsSync(bundled)) return null
  return makeLaunchAgent({ bundled, removed, bundleId: APP_ID })
}

/** "Show in Finder" of the runner log (runner issue 07, item 6). */
function showRunnerLog() {
  const folder = defaultLogFolder()
  const file = join(folder, LOG_FILE)
  // A runner that never ran has no log yet: then the folder, if it exists.
  if (existsSync(file)) shell.showItemInFolder(file)
  else if (existsSync(folder)) shell.showItemInFolder(folder)
}

let control: RunnerControl | null = null

export const runnerFeature: Feature = {
  name: "runner",
  handlers: {
    startRunner: () => control?.start(),
    stopRunner: () => control?.stop(),
    removeRunner: () => control?.remove(),
    getRunnerUpdate: () => control?.update() ?? NO_UPDATE,
    updateRunnerNow: () => control?.updateNow(),
    showRunnerLog: () => showRunnerLog(),
  },
  start(context) {
    const removed = removedFlag(context.dataDir)
    control = runnerControl({
      agent: launchAgentOf(removed),
      removed,
      watch: shellRunnerWatch,
      onUpdate(state) {
        context.window()?.webContents.send(channelOf("onRunnerUpdate"), state)
      },
    })
    void control.boot()
  },
}
