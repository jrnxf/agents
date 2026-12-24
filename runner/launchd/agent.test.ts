// The launch agent of the runner (runner issue 07, items 4 and 5), with a
// fake launchd, a fake line to the socket and a fake clock. The statuses of
// the fake are the ones that issue 07 measured on macOS 26.6.
import { afterEach, describe, expect, test } from "bun:test"
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import {
  makeLaunchAgent,
  type AgentStatus,
  type Clock,
  type Launchctl,
} from "./agent"
import { OLD_BINARY_FILE } from "./paths"
import { OLD_LABELS } from "./plist"
import { STARTS_FILE } from "./starts"

import type { RunnerLink } from "./link"

const folders: string[] = []
const unwatches: (() => void)[] = []

afterEach(() => {
  for (const unwatch of unwatches.splice(0)) unwatch()
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function deferred() {
  let resolve = () => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/**
 * A fake launchd with one service. `lingers` is the count of `print` calls
 * that still give 0 after a `bootout`, while the old job stops: a
 * `bootstrap` then gives 5.
 */
function fakeLaunchd() {
  const state = {
    loaded: false,
    disabled: false,
    running: false,
    lingers: 0,
    stopping: 0,
    /** The runner answers on its socket while it runs. */
    answers: true,
    threads: [] as { state: string }[],
    /** Called after each `kickstart -k`. */
    onKick: () => {},
    /** While set, `info()` waits for it. */
    infoHold: null as Promise<void> | null,
    /** A hung runner: `follow()` never answers. */
    followHangs: false,
    /** The status of the next `bootstrap`, in place of its own. */
    bootstrapFails: null as number | null,
  }
  const asks = { info: 0, threads: 0, follow: 0 }
  /** Each command with its status, as `bootout=0` or `kickstart -k=0`. */
  const log: string[] = []
  let job = deferred()

  function startJob() {
    state.running = true
    job = deferred()
  }
  function endJob() {
    if (!state.running) return
    state.running = false
    job.resolve()
  }

  function run(args: readonly string[]): number {
    switch (args[0]) {
      case "print":
        if (state.stopping > 0) {
          state.stopping -= 1
          return 0
        }
        return state.loaded ? 0 : 113
      case "bootstrap":
        if (state.bootstrapFails !== null) return state.bootstrapFails
        if (state.disabled || state.loaded || state.stopping > 0) return 5
        state.loaded = true
        startJob()
        return 0
      case "bootout":
        if (!state.loaded) return 3
        state.loaded = false
        endJob()
        state.stopping = state.lingers
        return 0
      case "enable":
        state.disabled = false
        return 0
      case "disable":
        state.disabled = true
        return 0
      case "kickstart":
        if (!state.loaded) return 113
        if (args[1] === "-k") {
          endJob()
          startJob()
          state.onKick()
        } else if (!state.running) {
          startJob()
        }
        return 0
      default:
        return 1
    }
  }

  const launchctl: Launchctl = async (args) => {
    const status = run(args)
    log.push(`${args[0]}${args[1] === "-k" ? " -k" : ""}=${status}`)
    return status
  }

  const up = () => state.running && state.answers
  const link: RunnerLink = {
    async info() {
      asks.info += 1
      if (state.infoHold !== null) await state.infoHold
      return up()
    },
    async threads() {
      asks.threads += 1
      return up() ? state.threads : null
    },
    async follow() {
      asks.follow += 1
      if (state.followHangs) return new Promise<never>(() => {})
      if (!up()) return null
      const own = deferred()
      void job.promise.then(own.resolve)
      return { ended: own.promise, close: own.resolve }
    },
  }

  return {
    state,
    asks,
    log,
    launchctl,
    link,
    /** The runner dies. The service stays loaded, in the throttle gap. */
    crash: endJob,
  }
}

/** Each sleep moves the time on at once. */
function fakeClock() {
  let now = 0
  const sleeps: number[] = []
  const clock: Clock = {
    now: () => now,
    async sleep(ms) {
      sleeps.push(ms)
      now += ms
      await new Promise((resolve) => setTimeout(resolve, 0))
    },
  }
  return { clock, sleeps }
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "runner-launchd-"))
  folders.push(root)
  mkdirSync(join(root, "app"))
  const bundled = join(root, "app", "tiller-runner")
  writeFileSync(bundled, "v1")
  const launchd = fakeLaunchd()
  const time = fakeClock()
  let removed = false
  const data = join(root, "data")
  /** A new start of the shell: the setting "removed" stays. */
  const make = () =>
    makeLaunchAgent({
      bundled,
      removed: {
        get: () => removed,
        set: (value) => {
          removed = value
        },
      },
      launchctl: launchd.launchctl,
      link: launchd.link,
      clock: time.clock,
      uid: 501,
      label: "test.runner",
      oldLabels: [],
      agentsFolder: join(root, "agents"),
      logFolder: join(root, "logs"),
      dataFolder: data,
    })
  return {
    bundled,
    launchd,
    time,
    make,
    agent: make(),
    plist: join(root, "agents", "test.runner.plist"),
    binary: join(data, "bin", "tiller-runner"),
    marker: join(data, "bin", "update-pending"),
    starts: join(root, "logs", STARTS_FILE),
  }
}

async function waitFor(check: () => boolean, what: string) {
  const deadline = Date.now() + 3_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

/** The commands from `from` on that start or stop the job. */
function moves(log: string[], from: number): string[] {
  return log.slice(from).filter((c) => /^(bootstrap|bootout|kickstart)/.test(c))
}

/** True when the act ends before a second of real time. */
async function ends(act: Promise<unknown>): Promise<boolean> {
  const late = new Promise<boolean>((resolve) => {
    setTimeout(() => resolve(false), 1_000)
  })
  return Promise.race([act.then(() => true), late])
}

function watched(s: ReturnType<typeof setup>) {
  const seen: AgentStatus[] = []
  unwatches.push(s.agent.watch((status) => seen.push(status)))
  return seen
}

describe("the launch agent", () => {
  test("the shell starts an agent that the owner disabled", async () => {
    const s = setup()
    await s.agent.install()
    await s.agent.stop()

    const shell = s.make()
    const mark = s.launchd.log.length
    expect(await shell.ensure()).toBe("down")
    // With no plist, `ensure()` installs: that runs no `enable` either.
    rmSync(s.plist)
    expect(await shell.ensure()).toBe("down")
    expect(
      s.launchd.log.slice(mark).filter((c) => c.startsWith("enable")),
    ).toEqual([])
    expect(s.launchd.state.running).toBe(false)
    expect(s.launchd.state.disabled).toBe(true)
  })

  test("an install over a running agent fails to bootstrap", async () => {
    const s = setup()
    await s.agent.install()
    s.launchd.state.lingers = 3

    const mark = s.launchd.log.length
    expect(await s.make().install()).toBe("up")
    expect(s.launchd.log.slice(mark)).toEqual([
      "bootout=0",
      "print=0",
      "print=0",
      "print=0",
      "print=113",
      "bootstrap=0",
    ])
  })

  test("an install after the rename leaves the old agent loaded", async () => {
    const s = setup()
    const agents = dirname(s.plist)
    const bin = dirname(s.binary)
    const old = OLD_LABELS[0] ?? ""
    // The old job runs, and the move by hand brought its binary along.
    s.launchd.state.loaded = true
    mkdirSync(agents, { recursive: true })
    writeFileSync(join(agents, `${old}.plist`), "the old plist")
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, OLD_BINARY_FILE), "the old runner")
    const calls: string[] = []
    const agent = makeLaunchAgent({
      bundled: s.bundled,
      removed: { get: () => false, set: () => {} },
      launchctl: (args) => {
        calls.push(args.join(" "))
        return s.launchd.launchctl(args)
      },
      link: s.launchd.link,
      clock: s.time.clock,
      uid: 501,
      label: "test.runner",
      agentsFolder: agents,
      logFolder: join(dirname(agents), "logs"),
      dataFolder: dirname(bin),
    })

    expect(await agent.install()).toBe("up")
    expect(calls).toContain(`bootout gui/501/${old}`)
    expect(existsSync(join(agents, `${old}.plist`))).toBe(false)
    expect(existsSync(join(bin, OLD_BINARY_FILE))).toBe(false)
    expect(readFileSync(s.binary, "utf8")).toBe("v1")
  })

  test("an update writes over the running binary in place", async () => {
    const s = setup()
    await s.agent.install()
    // The running runner holds its binary open.
    const held = openSync(s.binary, "r")
    try {
      writeFileSync(s.bundled, "v2")
      expect(await s.agent.update()).toBe("up")
      const old = Buffer.alloc(2)
      readSync(held, old, 0, 2, 0)
      expect(old.toString()).toBe("v1")
    } finally {
      closeSync(held)
    }
    expect(readFileSync(s.binary, "utf8")).toBe("v2")
    expect(existsSync(s.marker)).toBe(false)
  })

  test("an update cuts a turn that could have finished first", async () => {
    const s = setup()
    await s.agent.install()
    const kicks = () =>
      s.launchd.log.filter((c) => c.startsWith("kickstart -k"))

    // A turn runs.
    s.launchd.state.threads = [{ state: "running" }]
    writeFileSync(s.bundled, "v2")
    let asked = s.launchd.asks.threads
    const first = s.agent.update()
    await waitFor(() => s.launchd.asks.threads >= asked + 3, "the update polls")
    expect(kicks()).toEqual([])
    s.launchd.state.threads = [{ state: "idle" }]
    expect(await first).toBe("up")
    expect(kicks()).toHaveLength(1)

    // The shell quit after the rename: the marker restarts the runner at
    // the next start, after the turn.
    writeFileSync(s.marker, "")
    s.launchd.state.threads = [{ state: "waiting" }]
    asked = s.launchd.asks.threads
    const second = s.make().update()
    await waitFor(() => s.launchd.asks.threads >= asked + 3, "the update polls")
    expect(kicks()).toHaveLength(1)
    s.launchd.state.threads = []
    expect(await second).toBe("up")
    expect(kicks()).toHaveLength(2)
    expect(existsSync(s.marker)).toBe(false)

    // Loaded, and the runner does not answer yet: it can resume a cut turn.
    writeFileSync(s.marker, "")
    s.launchd.state.answers = false
    asked = s.launchd.asks.threads
    const third = s.make().update()
    await waitFor(() => s.launchd.asks.threads >= asked + 3, "the update polls")
    expect(kicks()).toHaveLength(2)
    s.launchd.state.answers = true
    expect(await third).toBe("up")
    expect(kicks()).toHaveLength(3)
  })

  test("an update offers the owner's ask while the runner does not answer", async () => {
    const s = setup()
    await s.agent.install()
    // An old binary that crash-loops: loaded, and it never answers.
    s.launchd.state.answers = false
    writeFileSync(s.bundled, "v2")
    const phases: string[] = []
    const ask = deferred()
    const update = s.agent.update({
      asked: ask.promise,
      onPhase: (phase) => phases.push(phase),
    })
    await waitFor(() => phases.includes("waiting"), "the wait shows")
    s.launchd.state.answers = true
    ask.resolve()
    expect(await update).toBe("up")
    expect(phases).toEqual(["waiting", "updating"])
  })

  test("the watch misses a runner that crashed", async () => {
    const s = setup()
    await s.agent.install()
    const seen = watched(s)
    await waitFor(() => seen.includes("up"), "the watch holds the stream")

    const mark = s.launchd.log.length
    const at = s.time.clock.now()
    const before = seen.length
    s.launchd.crash()
    await waitFor(() => s.launchd.state.running, "the watch starts the runner")
    await waitFor(() => seen.length >= before + 2, "the watch reports")
    expect(s.launchd.log.slice(mark)).toEqual(["print=0", "kickstart=0"])
    expect(seen.slice(before, before + 2)).toEqual(["starting", "up"])
    // It saw the end of the stream, with no poll.
    expect(s.time.clock.now()).toBe(at)
  })

  test("a stop of the runner starts it again", async () => {
    const s = setup()
    await s.agent.install()
    const seen = watched(s)
    await waitFor(() => seen.includes("up"), "the watch holds the stream")

    const sleeps = s.time.sleeps.length
    const mark = s.launchd.log.length
    await s.agent.stop()
    await waitFor(
      () => s.time.sleeps.length >= sleeps + 9,
      "the watch polls the runner",
    )
    expect(s.time.sleeps.slice(sleeps, sleeps + 9)).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000,
    ])
    expect(moves(s.launchd.log, mark)).toEqual(["bootout=0"])
    expect(
      s.launchd.log.slice(mark).filter((c) => c.startsWith("print")),
    ).toEqual(["print=113"])
    expect(s.launchd.state.running).toBe(false)

    expect(await s.agent.ensure()).toBe("down")
    expect(s.launchd.state.running).toBe(false)
  })

  test("an uninstall puts the runner back", async () => {
    const s = setup()
    await s.agent.install()
    const seen = watched(s)
    await waitFor(() => seen.includes("up"), "the watch holds the stream")

    const mark = s.launchd.log.length
    const follows = s.launchd.asks.follow
    await s.agent.uninstall()
    // Time for the watch to act on the end of the stream.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(moves(s.launchd.log, mark)).toEqual(["bootout=0"])
    expect(s.launchd.asks.follow).toBe(follows)
    expect(existsSync(s.plist)).toBe(false)
    expect(existsSync(s.binary)).toBe(false)

    // The next start of the shell, with a new binary in the app.
    writeFileSync(s.bundled, "v2")
    const later = s.launchd.log.length
    expect(await s.make().update()).toBe("removed")
    expect(s.launchd.log.slice(later)).toEqual([])
    expect(existsSync(s.binary)).toBe(false)
    expect(existsSync(s.marker)).toBe(false)

    // An uninstall while an update waits for no turn.
    const shell = s.make()
    expect(await shell.start()).toBe("up")
    writeFileSync(s.bundled, "v3")
    s.launchd.state.threads = [{ state: "running" }]
    const asked = s.launchd.asks.threads
    const updating = shell.update()
    await waitFor(() => s.launchd.asks.threads > asked, "the update waits")
    await shell.uninstall()
    expect(await updating).toBe("removed")
    expect(existsSync(s.binary)).toBe(false)
    expect(existsSync(s.marker)).toBe(false)
  })

  test("an uninstall during an ensure of the watch puts the files back", async () => {
    const s = setup()
    await s.agent.install()
    const seen = watched(s)
    await waitFor(() => seen.includes("up"), "the watch holds the stream")

    // The runner crashes, and the `ensure()` of the watch waits in
    // `link.info()` while the owner removes the runner.
    const hold = deferred()
    s.launchd.state.infoHold = hold.promise
    const asked = s.launchd.asks.info
    s.launchd.crash()
    await waitFor(() => s.launchd.asks.info > asked, "the watch runs ensure")
    s.launchd.state.infoHold = null
    // Time for an uninstall that does not wait for the watch to remove
    // the files before the `ensure()` goes on.
    const removing = s.agent.uninstall()
    await new Promise((resolve) => setTimeout(resolve, 20))
    hold.resolve()
    await removing
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(existsSync(s.plist)).toBe(false)
    expect(existsSync(s.binary)).toBe(false)
  })

  test("an uninstall ends while the watch waits for a hung runner", async () => {
    const s = setup()
    await s.agent.install()
    const seen = watched(s)
    await waitFor(() => seen.includes("up"), "the watch holds the stream")
    s.launchd.state.followHangs = true
    const asked = s.launchd.asks.follow
    s.launchd.crash()
    await waitFor(() => s.launchd.asks.follow > asked, "the watch follows")
    expect(await ends(s.agent.uninstall())).toBe(true)
    expect(existsSync(s.plist)).toBe(false)
  })

  test("a failed ensure of the watch reports down, and a start brings it back", async () => {
    const s = setup()
    await s.agent.install()
    const seen = watched(s)
    await waitFor(() => seen.includes("up"), "the watch holds the stream")
    // The runner dies, and the service is gone: the watch must bootstrap,
    // and launchd refuses it.
    s.launchd.state.bootstrapFails = 1
    s.launchd.crash()
    s.launchd.state.loaded = false
    await waitFor(() => seen.at(-1) === "down", "the watch reports down")
    s.launchd.state.bootstrapFails = null
    expect(await s.agent.start()).toBe("up")
    await waitFor(() => seen.at(-1) === "up", "the watch reports up")
  })

  test("a start right after a stop leaves the runner down", async () => {
    const s = setup()
    await s.agent.install()
    s.launchd.state.lingers = 3
    const stopping = s.agent.stop()
    expect(await s.agent.start()).toBe("up")
    await stopping
    expect(s.launchd.state.running).toBe(true)
    expect(s.launchd.state.disabled).toBe(false)
  })

  test("an update after a stop waits for ever", async () => {
    const s = setup()
    await s.agent.install()
    await s.agent.stop()

    writeFileSync(s.bundled, "v2")
    const mark = s.launchd.log.length
    expect(await s.agent.update()).toBe("deferred")
    expect(moves(s.launchd.log, mark)).toEqual([])
    expect(readFileSync(s.binary, "utf8")).toBe("v2")
    expect(existsSync(s.marker)).toBe(true)
    // `updating` cleared: a stop runs at once.
    expect(await ends(s.agent.stop())).toBe(true)
    // The next start loads the new binary, and ends the marker.
    expect(await s.agent.start()).toBe("up")
    expect(existsSync(s.marker)).toBe(false)

    // A new binary whose runner never answers.
    s.launchd.state.onKick = () => {
      s.launchd.state.answers = false
    }
    writeFileSync(s.bundled, "v3")
    const at = s.time.clock.now()
    expect(await s.agent.update()).toBe("down")
    expect(s.time.clock.now() - at).toBeGreaterThanOrEqual(20_000)
    expect(existsSync(s.marker)).toBe(true)
    expect(await ends(s.agent.uninstall())).toBe(true)
  })

  test("the owner's start of the runner gives a full try after the limit", async () => {
    const s = setup()
    await s.agent.install()
    // The runner stopped its loop of failed starts with a clean exit.
    writeFileSync(s.starts, "[1,2,3,4,5]")
    s.launchd.crash()
    // The shell's own ensure must not start the loop again.
    await s.make().ensure()
    expect(existsSync(s.starts)).toBe(true)
    expect(await s.agent.start()).toBe("up")
    expect(existsSync(s.starts)).toBe(false)
    // A folder at the path of the record does not fail the owner's start.
    mkdirSync(s.starts)
    s.launchd.crash()
    expect(await s.agent.start()).toBe("up")
  })

  test("the plist names the binary under the real path of a linked data folder", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "runner-launchd-")))
    folders.push(root)
    mkdirSync(join(root, "real", "data"), { recursive: true })
    mkdirSync(join(root, "agent", "data"), { recursive: true })
    // A chain of two links on the way to the data folder.
    symlinkSync(join(root, "real"), join(root, "middle"))
    symlinkSync(join(root, "middle"), join(root, "first"))
    const bundled = join(root, "tiller-runner")
    writeFileSync(bundled, "v1")
    const launchd = fakeLaunchd()
    const plist = join(root, "agents", "test.runner.plist")
    const make = () =>
      makeLaunchAgent({
        bundled,
        removed: { get: () => false, set: () => {} },
        launchctl: launchd.launchctl,
        link: launchd.link,
        clock: fakeClock().clock,
        uid: 501,
        label: "test.runner",
        oldLabels: [],
        agentsFolder: join(root, "agents"),
        logFolder: join(root, "logs"),
        dataFolder: join(root, "first", "data"),
      })
    const agent = make()
    // The agent moves the middle link after the shell read the path.
    unlinkSync(join(root, "middle"))
    symlinkSync(join(root, "agent"), join(root, "middle"))
    await agent.install()
    const real = `<string>${join(root, "real", "data", "bin", "tiller-runner")}</string>`
    expect(readFileSync(plist, "utf8")).toContain(real)
    // The next start of the shell reads the moved link. Neither its install
    // nor its update may point launchd at a binary in the agent's folder.
    const late = make()
    await expect(late.install()).rejects.toThrow("remove the runner in the app")
    mkdirSync(join(root, "agent", "data", "bin"))
    writeFileSync(
      join(root, "agent", "data", "bin", "tiller-runner"),
      "planted",
    )
    await expect(late.update()).rejects.toThrow("remove the runner in the app")
    expect(readFileSync(plist, "utf8")).toContain(real)
  })
})
