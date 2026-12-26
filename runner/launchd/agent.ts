// The launch agent of the runner, as the desktop shell drives it (runner
// issue 07, items 4 and 5). The shell installs the agent, starts it when it
// does not run, watches it, stops it, removes it and updates its binary.
// launchd starts the runner at login and after a crash (decision 0010).
//
// It runs in the main process of Electron, so it uses only `node:` modules.
// It takes the command runner, the line to the socket, the clock and each
// folder as options, so a test gives fakes and temporary folders.
//
// It reads only the exit status of `launchctl print`, never its output,
// which "is NOT API in any sense at all" (`launchctl(1)`). The statuses it
// acts on were measured on macOS 26.6 (issue 07, facts):
// - `print`: 0 when the service is loaded, 113 when it is not.
// - `bootstrap`: 5 for a disabled service, an old job that still stops, or
//   a service that is loaded already.
// - `bootout`: 3 when the service is not loaded. It returns before the job
//   exits.
import { execFile } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { createReadStream, existsSync, realpathSync } from "node:fs"
import {
  chmod,
  copyFile,
  mkdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"

import { socketLink, type RunnerLink } from "./link"
import {
  BINARY_FILE,
  defaultAgentsFolder,
  defaultDataFolder,
  defaultLogFolder,
  MARKER_FILE,
  OLD_BINARY_FILE,
  SOCKET_FILE,
} from "./paths"
import {
  EXIT_TIMEOUT_S,
  LABEL,
  makePlist,
  OLD_LABELS,
  THROTTLE_S,
} from "./plist"
import { clearStarts, readSmallFile } from "./starts"

/** Runs `launchctl` with these arguments, and gives its exit status. */
export type Launchctl = (args: readonly string[]) => Promise<number>

export type Clock = {
  now(): number
  sleep(ms: number): Promise<void>
}

/** What the shell shows of the runner. */
export type AgentStatus = "up" | "starting" | "down"

/**
 * What an update did. `current`: nothing to do. `removed`: the owner removed
 * the runner. `deferred`: the service is not loaded, so the next `start()`
 * loads the new files.
 */
export type UpdateResult = AgentStatus | "current" | "removed" | "deferred"

/**
 * Where an update is, for the screens of the shell (desktop shell spec
 * 5.6): it waits until no turn runs, or it holds the state `updating`.
 */
export type UpdatePhase = "waiting" | "updating"

export type UpdateOptions = {
  /** Resolves when the owner asks for the update ("Update now"). */
  asked?: Promise<void>
  /**
   * Each phase that the update enters. It ends when `update()` resolves.
   * `waiting` comes only after a poll finds a turn that runs.
   */
  onPhase?: (phase: UpdatePhase) => void
}

/** A setting that the shell keeps: "the owner removed the runner". */
export type RemovedFlag = { get(): boolean; set(value: boolean): void }

export type LaunchAgentOptions = {
  /** The runner binary in the app. */
  bundled: string
  /** The shell's setting "the owner removed the runner". */
  removed: RemovedFlag
  launchctl?: Launchctl
  /** The line to the socket of the runner. */
  link?: RunnerLink
  clock?: Clock
  uid?: number
  label?: string
  oldLabels?: readonly string[]
  /** Default `~/Library/LaunchAgents`. */
  agentsFolder?: string
  /** Default `~/Library/Logs/tiller`. */
  logFolder?: string
  /** The data folder of the runner, for the socket. */
  dataFolder?: string
  /** Default `bin` in the data folder (issue 07, pick 2). */
  binFolder?: string
  bundleId?: string
  /** For a test: `EnvironmentVariables` of the plist. */
  env?: Readonly<Record<string, string>>
}

export type LaunchAgent = {
  /** Copies the binary, writes the plist, and loads the agent. */
  install(): Promise<AgentStatus>
  /** The owner starts the runner: `enable`, then `ensure()`. */
  start(): Promise<AgentStatus>
  /** Starts the runner when it does not run. The shell calls it at start. */
  ensure(): Promise<AgentStatus>
  /** The owner stops the runner: `disable`, then `bootout`. */
  stop(): Promise<void>
  /** The owner removes the runner. The store stays. */
  uninstall(): Promise<void>
  /** Holds the stream of the runner, and calls `ensure()` when it ends. */
  watch(onChange: (status: AgentStatus) => void): () => void
  /**
   * Puts the binary of the app in place when it differs, after no turn
   * runs or after `asked` resolves (the owner asks for the update).
   */
  update(options?: UpdateOptions): Promise<UpdateResult>
}

/** The poll of `print` after a `bootout`, and of `GET /v1/info` at a start. */
export const POLL_MS = 250

/**
 * The poll of the turns while an update waits. No data exists for it. A
 * call on the local socket costs little.
 */
export const TURN_POLL_MS = 5_000

/**
 * The first gap and the cap of the poll of `GET /v1/info` after `down`.
 * No data exists for either. launchd restarts a crashed runner by itself,
 * so the watch only looks.
 */
export const DOWN_FIRST_MS = 1_000
export const DOWN_CAP_MS = 60_000

/** The status of `launchctl print` for a service that is not loaded. */
const NOT_LOADED = 113
/** The status of `bootstrap` for the three causes of issue 07, facts. */
const IO_ERROR = 5
/** The status of `bootout` for a service that is not loaded. */
const NO_SUCH_PROCESS = 3

export class LaunchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "LaunchError"
  }
}

/**
 * A remove that took the runner down but could not delete all its files.
 * The runner is down: only files are left.
 */
export class FilesLeftError extends LaunchError {
  constructor(cause: unknown) {
    super("The runner is down, but its files could not all be removed.")
    this.name = "FilesLeftError"
    this.cause = cause
  }
}

export const systemLaunchctl: Launchctl = (args) =>
  new Promise((resolve) => {
    execFile("/bin/launchctl", [...args], (error) => {
      if (error === null) {
        resolve(0)
        return
      }
      const code = (error as { code?: unknown }).code
      resolve(typeof code === "number" ? code : 1)
    })
  })

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest("hex")
}

/**
 * Writes a temporary file in the same folder, then renames it over the
 * path. The rename keeps the file of a running runner, and a reader never
 * sees half a file.
 */
async function replace(
  path: string,
  write: (temp: string) => Promise<void>,
  mode: number,
) {
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    await write(temp)
    await chmod(temp, mode)
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

/**
 * The real path of a folder, or of the nearest folder above it that exists,
 * with the rest of the path after it. It makes no folder, so the shell can
 * call it at each start.
 */
function realFolder(path: string): string {
  const rest: string[] = []
  let at = resolve(path)
  for (;;) {
    try {
      return join(realpathSync.native(at), ...rest)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      // A loop of links, a folder the shell cannot read, or a file on the
      // way: the install checks the path again and names the fault.
      if (code !== "ENOENT") return resolve(path)
      const up = dirname(at)
      if (up === at) return resolve(path)
      rest.unshift(basename(at))
      at = up
    }
  }
}

/** The largest plist that the shell reads. Its own plist takes about 1 KiB. */
const PLIST_LIMIT = 64 * 1024

function unescape(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
}

type Watching = {
  ended: boolean
  close: (() => void) | null
  wake: (() => void) | null
  /** The loop, which ends after the `ensure()` it runs. */
  done: Promise<void>
  /** Resolves when the watch ends, so the loop stops waiting for a stream. */
  stopped: Promise<null>
  stop: () => void
}

export function makeLaunchAgent(options: LaunchAgentOptions): LaunchAgent {
  const launchctl = options.launchctl ?? systemLaunchctl
  const clock = options.clock ?? systemClock
  const uid = options.uid ?? process.getuid?.() ?? 0
  const label = options.label ?? LABEL
  const domain = `gui/${uid}`
  const service = `${domain}/${label}`
  const agentsFolder = options.agentsFolder ?? defaultAgentsFolder()
  const logFolder = options.logFolder ?? defaultLogFolder()
  // The real path, read once (runner issue 27, item 7). The plist, the
  // binary and the socket name it, so a link on the way to the data folder
  // that changes later cannot point launchd at another binary.
  const dataFolder = realFolder(options.dataFolder ?? defaultDataFolder())
  const binFolder = options.binFolder ?? join(dataFolder, "bin")
  const link = options.link ?? socketLink(join(dataFolder, SOCKET_FILE))
  const plistPath = join(agentsFolder, `${label}.plist`)
  const binPath = join(binFolder, BINARY_FILE)
  const markerPath = join(binFolder, MARKER_FILE)
  const { removed } = options

  /**
   * The shell's own act: a stop (also an uninstall) or an update. One at a
   * time, so a `kickstart -k` never meets the `bootout` of a stop (status
   * 37). While one runs, a stream that ends calls no `ensure()`.
   */
  let act: "stopping" | "updating" | null = null
  let actWaiters: (() => void)[] = []
  /**
   * The runner was reported down. The watch then asks only `GET /v1/info`,
   * and calls no `ensure()` until `start()`, `install()` or the next start
   * of the shell.
   */
  let down = false
  let listener: ((status: AgentStatus) => void) | null = null
  let watching: Watching | null = null

  function plist(): string {
    return makePlist({
      label,
      program: binPath,
      logFolder,
      ...(options.bundleId === undefined ? {} : { bundleId: options.bundleId }),
      ...(options.env === undefined ? {} : { env: options.env }),
    })
  }

  function report(status: AgentStatus): AgentStatus {
    if (status === "down") down = true
    listener?.(status)
    return status
  }

  async function idle() {
    while (act !== null) {
      await new Promise<void>((resolve) => actWaiters.push(resolve))
    }
  }

  async function claim(kind: "stopping" | "updating") {
    // No `await` between the check and the set when no act runs: an
    // `await idle()` here would let a second act pass the same check.
    while (act !== null) {
      await new Promise<void>((resolve) => actWaiters.push(resolve))
    }
    act = kind
  }

  function release() {
    act = null
    const waiters = actWaiters
    actWaiters = []
    for (const wake of waiters) wake()
  }

  async function print(target = service): Promise<number> {
    return launchctl(["print", target])
  }

  /**
   * Polls `print` until the service is not loaded, for at most
   * `ExitTimeOut` plus 10s. With `probe`, an answer of the runner ends the
   * poll too.
   */
  async function gone(
    target = service,
    probe?: () => Promise<boolean>,
  ): Promise<"gone" | "up" | "timeout"> {
    const deadline = clock.now() + (EXIT_TIMEOUT_S + 10) * 1_000
    for (;;) {
      if ((await print(target)) === NOT_LOADED) return "gone"
      if (probe !== undefined && (await probe())) return "up"
      if (clock.now() >= deadline) return "timeout"
      await clock.sleep(POLL_MS)
    }
  }

  /** `bootout`, then the wait until the old job is gone. */
  async function unload(target = service) {
    const status = await launchctl(["bootout", target])
    if (status !== 0 && status !== NO_SUCH_PROCESS) {
      throw new LaunchError(
        `launchctl bootout ${target} failed with status ${status}.`,
      )
    }
    if ((await gone(target)) === "timeout") {
      throw new LaunchError(
        `The launch agent ${target} did not stop within ${EXIT_TIMEOUT_S + 10}s.`,
      )
    }
  }

  /**
   * After a `kickstart` or a `bootstrap` with status 0: neither proves a
   * start, so it asks `GET /v1/info` for at most the throttle time plus 10s.
   */
  async function waitUp(): Promise<AgentStatus> {
    report("starting")
    const deadline = clock.now() + (THROTTLE_S + 10) * 1_000
    for (;;) {
      if (await link.info()) return report("up")
      if (clock.now() >= deadline) return report("down")
      await clock.sleep(POLL_MS)
    }
  }

  /** `bootstrap`, with the check of a status 5 (issue 07, item 4). */
  async function load(): Promise<AgentStatus> {
    const first = await launchctl(["bootstrap", domain, plistPath])
    if (first === 0) return waitUp()
    if (first !== IO_ERROR) {
      throw new LaunchError(
        `launchctl bootstrap ${domain} ${plistPath} failed with status ${first}.`,
      )
    }
    // A disabled agent, or another load error: it stays down.
    if ((await print()) !== 0) return report("down")
    // Another caller loaded it, or an old job still stops.
    const waited = await gone(service, () => link.info())
    if (waited === "up") return report("up")
    if (waited === "timeout") return report("down")
    const second = await launchctl(["bootstrap", domain, plistPath])
    return second === 0 ? waitUp() : report("down")
  }

  /**
   * The plist on disk names the binary that launchd runs. A shell that
   * starts after a link on the way to the data folder changed reads another
   * real path (runner issue 27, item 7). So before a write of the plist, the
   * binary that it names must be this binary. Else only the owner moves the
   * runner: a remove in the app deletes the plist, and the next start
   * installs it here.
   */
  function checkPlistBinary() {
    const text = readSmallFile(plistPath, PLIST_LIMIT)
    if (text === null) return
    const match =
      /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(
        text,
      )
    if (match?.[1] === undefined) return
    const named = unescape(match[1])
    if (named === binPath) return
    try {
      // A plist of an older shell names the path as given, through a link.
      if (
        join(realpathSync.native(dirname(named)), basename(named)) === binPath
      )
        return
    } catch {
      // Its folder is gone: it is not this binary.
    }
    throw new LaunchError(
      `The launch agent runs ${named}, not ${binPath}. If you moved the data folder, remove the runner in the app and start it again.`,
    )
  }

  async function install(): Promise<AgentStatus> {
    down = false
    checkPlistBinary()
    await mkdir(dataFolder, { recursive: true, mode: 0o700 })
    // A link put on the way since the shell read the path would take the
    // binary somewhere else.
    if ((await realpath(dataFolder)) !== dataFolder) {
      throw new LaunchError(
        `The data folder ${dataFolder} is now behind a link. Remove the link, and start the runner again.`,
      )
    }
    await mkdir(binFolder, { recursive: true, mode: 0o700 })
    await replace(binPath, (temp) => copyFile(options.bundled, temp), 0o755)
    await mkdir(agentsFolder, { recursive: true })
    await replace(plistPath, (temp) => writeFile(temp, plist()), 0o644)
    // launchd would make a missing folder with mode 0744.
    await mkdir(logFolder, { recursive: true, mode: 0o700 })
    for (const old of options.oldLabels ?? OLD_LABELS) {
      await unload(`${domain}/${old}`)
      await rm(join(agentsFolder, `${old}.plist`), { force: true })
    }
    // A move of the data folder by hand brings the binary of the old name
    // with it (the tiller identifiers spec, issue 04).
    await rm(join(binFolder, OLD_BINARY_FILE), { force: true })
    await unload()
    return load()
  }

  async function ensure(): Promise<AgentStatus> {
    if (await link.info()) return report("up")
    // An uninstall can remove the files during the `link.info()` above.
    // `start()` clears the flag first, so only an owner's start installs.
    if (removed.get()) return report("down")
    if (!existsSync(plistPath) || !existsSync(binPath)) return install()
    const printed = await print()
    if (printed === 0) {
      const status = await launchctl(["kickstart", service])
      return status === 0 ? waitUp() : report("down")
    }
    if (printed === NOT_LOADED) return load()
    return report("down")
  }

  async function start(): Promise<AgentStatus> {
    // A `kickstart` while a `bootout` still stops the job starts nothing
    // (status 37), so a start waits for a stop or an update to end.
    await idle()
    removed.set(false)
    const status = await launchctl(["enable", service])
    if (status !== 0) {
      throw new LaunchError(
        `launchctl enable ${service} failed with status ${status}.`,
      )
    }
    down = false
    // The owner's start gets a full try, also after the runner stopped its
    // loop of failed starts (runner issue 27). Only this act clears the
    // count: an `ensure()` of the shell does not.
    try {
      clearStarts(logFolder)
    } catch (error) {
      // A folder at the path of the record: the runner reads it as empty.
      console.error(
        "The count of the runner's starts could not be removed.",
        error,
      )
    }
    watching?.wake?.()
    const loaded = (await print()) === 0
    const result = await ensure()
    // This start loaded the files on disk, so an update that a stop
    // deferred is done. A runner that was loaded can run the old binary.
    if (result === "up" && !loaded) await rm(markerPath, { force: true })
    if (listener !== null && watching === null) openWatch()
    return result
  }

  /** `disable`, `bootout` and the poll. The plist stays. */
  async function takeDown() {
    const status = await launchctl(["disable", service])
    if (status !== 0) {
      throw new LaunchError(
        `launchctl disable ${service} failed with status ${status}.`,
      )
    }
    await unload()
  }

  async function stop() {
    await claim("stopping")
    try {
      await takeDown()
      // The owner's disable stands: the watch only polls from here.
      report("down")
    } finally {
      release()
    }
  }

  async function uninstall() {
    // First, so an update that wakes in its wait sees it.
    removed.set(true)
    // Else the stream that the bootout ends makes the watch call
    // `ensure()`, which copies the files back. The wait for the loop also
    // lets an `ensure()` in flight end before the files go. The loop can
    // wait in `idle()`, so this wait comes before the claim.
    await endWatch()
    await claim("stopping")
    try {
      await takeDown()
      try {
        await rm(plistPath, { force: true })
        await rm(binPath, { force: true })
        await rm(markerPath, { force: true })
      } catch (error) {
        report("down")
        throw new FilesLeftError(error)
      }
      report("down")
    } finally {
      release()
    }
  }

  /** A sleep that `start()` and the end of the watch cut short. */
  function nap(own: Watching, ms: number): Promise<void> {
    return new Promise((resolve) => {
      own.wake = resolve
      void clock.sleep(ms).then(resolve)
    })
  }

  async function loop(own: Watching) {
    let gap = DOWN_FIRST_MS
    while (!own.ended) {
      await idle()
      if (own.ended) return
      if (down) {
        await nap(own, gap)
        gap = Math.min(gap * 2, DOWN_CAP_MS)
        if (own.ended) return
        if (act !== null || !down) continue
        if (!(await link.info())) continue
      }
      const following = link.follow()
      const stream = await Promise.race([following, own.stopped])
      if (own.ended) {
        void following.then((late) => late?.close())
        return
      }
      if (stream === null) {
        if (down) continue
        // The runner did not take the stream. After the `ensure()`, the
        // next try waits a moment, so a runner that answers `GET /v1/info`
        // but not the stream makes no tight loop.
        if (act === null && !removed.get()) await tryEnsure()
        await nap(own, DOWN_FIRST_MS)
        continue
      } else {
        gap = DOWN_FIRST_MS
        own.close = stream.close
        report("up")
        await stream.ended
        own.close = null
        if (own.ended) return
      }
      // A stop or an update ended the stream: its end decides.
      if (act !== null) continue
      if (down || removed.get()) {
        down = true
        continue
      }
      await tryEnsure()
    }
  }

  /** An `ensure()` of the watch: a failed one reports `down`, and the poll goes on. */
  async function tryEnsure() {
    try {
      await ensure()
    } catch (error) {
      console.error("The watch could not start the runner.", error)
      report("down")
    }
  }

  function openWatch() {
    if (watching !== null) return
    const stopped = Promise.withResolvers<null>()
    const own: Watching = {
      ended: false,
      close: null,
      wake: null,
      done: Promise.resolve(),
      stopped: stopped.promise,
      stop: () => stopped.resolve(null),
    }
    watching = own
    own.done = loop(own).catch((error: unknown) => {
      console.error("The watch of the runner ended.", error)
      if (watching === own) watching = null
      report("down")
    })
  }

  /** Ends the watch, and gives the end of its loop. */
  async function endWatch(): Promise<void> {
    const own = watching
    if (own === null) return
    watching = null
    own.ended = true
    own.stop()
    own.close?.()
    own.wake?.()
    await own.done
  }

  function watch(onChange: (status: AgentStatus) => void) {
    listener = onChange
    openWatch()
    return () => {
      void endWatch()
      listener = null
    }
  }

  /**
   * Waits until no turn runs, the service is not loaded, or the owner asks.
   * It calls `onWait` once, when a poll finds a turn that runs, or when the
   * runner still gives no threads after the first nap. A runner that never
   * answers (an old binary in a crash loop) then shows "Update now" too.
   */
  async function noTurn(asked: Promise<void> | undefined, onWait: () => void) {
    let ask = false
    let waiting = false
    let napped = false
    const asking = asked?.then(() => {
      ask = true
    })
    for (;;) {
      if (ask) return
      if ((await print()) === NOT_LOADED) return
      // While the service is loaded and the runner does not answer yet, it
      // can resume a cut turn a moment later (spec 5.5), so the wait goes on.
      const threads = await link.threads()
      const running = threads?.some(
        (one) => one.state === "running" || one.state === "waiting",
      )
      if (running === false) return
      if (!waiting && (running === true || (threads === null && napped))) {
        waiting = true
        onWait()
      }
      const nap = clock.sleep(TURN_POLL_MS)
      await (asking === undefined ? nap : Promise.race([nap, asking]))
      napped = true
    }
  }

  async function update({
    asked,
    onPhase,
  }: UpdateOptions = {}): Promise<UpdateResult> {
    if (removed.get()) return "removed"
    if (!existsSync(plistPath) || !existsSync(binPath)) return "current"
    const pending = existsSync(markerPath)
    checkPlistBinary()
    const fresh = (await sha256(options.bundled)) !== (await sha256(binPath))
    const changed = readSmallFile(plistPath, PLIST_LIMIT) !== plist()
    if (!pending && !fresh && !changed) return "current"
    await noTurn(asked, () => onPhase?.("waiting"))
    // The wait can last hours, and an uninstall in it finds no act to wait
    // for, so the flag is read again here and after the claim.
    if (removed.get()) return "removed"
    await claim("updating")
    try {
      if (removed.get()) return "removed"
      onPhase?.("updating")
      // Before the rename: a quit between the rename and the restart leaves
      // the hashes equal, and the marker says that the restart is due.
      if (fresh || changed) await writeFile(markerPath, "")
      if (fresh) {
        await replace(binPath, (temp) => copyFile(options.bundled, temp), 0o755)
      }
      if (changed) {
        await replace(plistPath, (temp) => writeFile(temp, plist()), 0o644)
      }
      // Not loaded, as after `stop()`: a stopped runner never answers, and
      // `kickstart -k` would fail with 113. The next `start()` loads the
      // new files.
      if ((await print()) === NOT_LOADED) return "deferred"
      let status: AgentStatus
      if (changed) {
        await unload()
        status = await load()
      } else {
        const kicked = await launchctl(["kickstart", "-k", service])
        status = kicked === 0 ? await waitUp() : report("down")
      }
      // Only an answer of the new runner ends the marker: a runner that
      // still runs the old binary answers too, so the first answer of an
      // `ensure()` cannot.
      if (status === "up") await rm(markerPath, { force: true })
      return status
    } finally {
      release()
    }
  }

  return { install, start, ensure, stop, uninstall, watch, update }
}
