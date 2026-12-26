// The files of the runner on the hub (hub copy spec 5.10, issue 10). Two
// parts, which the line client of the hub copy (issue 04) calls:
//
// - The sender. After the hub acks a batch, the line calls `acked` with its
//   entries. The sender holds each file that they name for the owner `hub`
//   in the attachment store, then puts the files on the hub one at a time,
//   in the order of the acks, with `PUT /v1/runner/files/:sha256`. `acked`
//   returns at once: a file never holds back a batch (rule 3). The hold
//   keeps the file from the sweep of the store, and it is the queue after a
//   restart.
// - The fetch. Before the runner accepts a command, the mailbox calls
//   `fetchCommandFiles`. It reads each file that the command names and the
//   store lacks with `GET /v1/runner/files/:sha256`, and stores it with the
//   hash of its id as `expect`, so the store keeps no other bytes.
//
// A request carries the runner credential in `Authorization`, never in the
// URL, and no log line holds it.

import {
  type Entry,
  fileBodyDeadlineMs,
  namedFileRefs,
  namedFiles,
  REFUSAL,
  type Refusal,
} from "@jrnxf/tiller/chat/protocol"

import { nameIsValid } from "../attachments/limits"
import { AttachmentRefused, type AttachmentStore } from "../attachments/store"
import { type Fetch, hubCodeOf, shownCode } from "./pairing"

/** The owner of the holds of the sender in the attachment store. */
export const HUB_OWNER = "hub"

/**
 * The most bytes of an answer to a put that the sender reads for its code.
 * The code of the hub fits in far less. A server at the URL of the hub, or a
 * proxy, chooses the body, so the rest is cancelled.
 */
const CODE_LIMIT = 4 * 1024

/** Where the files go: the origin of the hub and the runner credential. */
export type HubTarget = { url: string; credential: string }

/** The waits between two tries of one file: doubled from the first, capped. */
export const FILE_RETRY = { firstMs: 1000, maxMs: 60_000 } as const

/**
 * The refusals of a proxy that one file gets before the sender lets it go:
 * the 10 tries of one request of rclone (`--low-level-retries`). The count
 * starts again with the runner, so a restart gives a file 10 more tries.
 */
export const PROXY_REFUSALS = 10

/**
 * The puts out of time that one file gets before the sender lets it go.
 * Each one can take a whole time limit of bandwidth (about 28m for 50 MiB),
 * so the cap is small. No data gives the number: three tries cover a hub
 * that hangs for one or two of them. The count starts again with the
 * runner, as `PROXY_REFUSALS` does.
 */
export const LATE_PUTS = 3

/**
 * The time that the runner waits for an answer past the time limit of the
 * hub for the body of a put. The runner clock starts before the connect and
 * TLS, and the hub hashes and renames the file after the body, so the
 * answer of the hub comes first.
 */
export const PUT_MARGIN_MS = 30_000

export type FileSender = {
  /**
   * The hub acked a batch: the sender holds and queues each file that its
   * entries name and that it does not queue already. Returns at once.
   */
  acked(entries: readonly Entry[]): void
  /**
   * The hub lacks these files, which the entries of its copies name (the
   * `files` frame after `welcome`, issue 18): the sender holds and queues
   * each one that it does not queue already. It skips a file that it put
   * in this run, as the frame can come after the put ends, and a file that
   * the store lost. A file that the hub or a proxy refused gets one more
   * try, as the frame comes once in each connect. Returns at once.
   */
  missing(ids: readonly string[]): void
  /** Sends again after a pause: the line opened again. */
  resume(): void
  /**
   * The pairing ended (`DELETE /v1/hub`): the sender lets go of each file
   * that it holds for the hub, and sends no more.
   */
  forget(): void
  /** Stops the sends. A put in flight ends. The holds stay. */
  stop(): Promise<void>
  /** Resolves when the queue is empty, paused or stopped. */
  idle(): Promise<void>
}

export type FileSenderOptions = {
  store: Pick<AttachmentStore, "open" | "hold" | "release" | "held">
  /** The hub of `hub.json`, read at each put. Null: not paired. */
  hub: () => HubTarget | null
  fetch?: Fetch
  log?: (line: string) => void
  retry?: { firstMs: number; maxMs: number }
  /** For tests. The default is `PROXY_REFUSALS`. */
  proxyRefusals?: number
  /** For tests. The default is `LATE_PUTS`. */
  latePuts?: number
  /**
   * For tests. The time limit of a put. The default is `fileBodyDeadlineMs`
   * plus `PUT_MARGIN_MS`.
   */
  putDeadline?: (length: number) => number
}

type Outcome =
  | "sent"
  | "lost"
  | "dropped"
  | "retry"
  | "later"
  | "late"
  | "pause"

export function createFileSender(options: FileSenderOptions): FileSender {
  const { store } = options
  const send = options.fetch ?? fetch
  const log = options.log ?? ((line: string) => console.warn(line))
  const retry = options.retry ?? FILE_RETRY
  const proxyRefusals = options.proxyRefusals ?? PROXY_REFUSALS
  const latePuts = options.latePuts ?? LATE_PUTS
  const putDeadline =
    options.putDeadline ??
    ((length: number) => fileBodyDeadlineMs(length) + PUT_MARGIN_MS)
  // The refusals of a proxy of each file in the queue.
  const refusals = new Map<string, number>()
  // The puts out of time of each file in the queue.
  const lates = new Map<string, number>()
  // The files that a batch before a restart named, then each new one.
  const queue: string[] = store.held(HUB_OWNER)
  const queued = new Set(queue)
  // The files that the hub took in this run, and the files that the store
  // lost in it. The `files` frame skips both: the frame can come after a
  // put ends, and no put can give the hub a lost file.
  const sent = new Set<string>()
  const lost = new Set<string>()
  let paused = false
  let stopped = false
  let running: Promise<void> | null = null
  let wake: (() => void) | null = null
  let abort = new AbortController()
  // Grows at each `forget`, so a put that was in flight then leaves the new
  // queue and its holds alone.
  let generation = 0
  // The log of a body over `CODE_LIMIT` comes once in each run.
  let cutLogged = false

  function kick() {
    if (running !== null || stopped || paused || queue.length === 0) return
    running = work().finally(() => {
      running = null
      // An `acked` during the last await of the loop.
      kick()
    })
  }

  async function work() {
    let failures = 0
    while (!stopped && !paused && queue.length > 0) {
      const id = queue[0]
      if (id === undefined) break
      const before = generation
      const outcome = await sendOne(id)
      if (stopped || generation !== before) continue
      const refused = outcome === "later" ? (refusals.get(id) ?? 0) + 1 : 0
      if (refused >= proxyRefusals) {
        log(
          `A proxy refused the file ${id} ${refused} times, so it does not go to the hub.`,
        )
      }
      const late = outcome === "late" ? (lates.get(id) ?? 0) + 1 : 0
      if (late >= latePuts) {
        log(
          `The put of the file ${id} ran out of time ${late} times, so it does not go to the hub.`,
        )
      }
      if (
        outcome === "sent" ||
        outcome === "lost" ||
        outcome === "dropped" ||
        refused >= proxyRefusals ||
        late >= latePuts
      ) {
        queue.shift()
        queued.delete(id)
        refusals.delete(id)
        lates.delete(id)
        store.release(HUB_OWNER, id)
        if (outcome === "sent") sent.add(id)
        if (outcome === "lost") lost.add(id)
        failures = 0
      } else if (outcome === "pause") {
        paused = true
      } else {
        // A file whose put failed goes to the end, so it holds back no other
        // file: a proxy refused it, its put ran out of time, or the hub did
        // not answer. It keeps its hold, up to the cap of each kind.
        if (outcome === "later") refusals.set(id, refused)
        if (outcome === "late") lates.set(id, late)
        queue.push(queue.shift() ?? id)
        failures += 1
        await wait(Math.min(retry.maxMs, retry.firstMs * 2 ** (failures - 1)))
      }
    }
  }

  function wait(ms: number): Promise<void> {
    return new Promise((done) => {
      const timer = setTimeout(finish, ms)
      function finish() {
        clearTimeout(timer)
        wake = null
        done()
      }
      wake = finish
    })
  }

  async function sendOne(id: string): Promise<Outcome> {
    // Before any await: a `forget` while the store opens the file aborts
    // this signal, so the put never goes to the hub of before.
    const signal = abort.signal
    const target = options.hub()
    if (target === null) return "pause"
    const opened = await store.open(id)
    if (opened === null) {
      // The store has no good bytes of it: no put can give the hub this
      // file. The phone shows it as not copied.
      log(`The file ${id} is not in the store, so it does not go to the hub.`)
      return "lost"
    }
    // The put ends after the time limit that the hub sets for its body, so
    // a hub or a proxy that takes the bytes and never answers holds back no
    // later file for good. It counts as a failure that a new try may fix:
    // the file keeps its hold, and goes again after the wait, behind the
    // other files of the queue.
    const limit = new AbortController()
    const timer = setTimeout(() => limit.abort(), putDeadline(opened.file.size))
    let response: Response
    let code: string | null = null
    let cut = false
    try {
      response = await send(`${target.url}/v1/runner/files/${id}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${target.credential}`,
          "Content-Type": "application/octet-stream",
        },
        body: opened.file,
        // No redirect: Bun follows a 307 to another origin with the body,
        // so the bytes would leave for a server that is not the hub.
        redirect: "error",
        signal: AbortSignal.any([signal, limit.signal]),
      })
      code = await hubCodeOf(response, CODE_LIMIT, () => {
        cut = true
      })
      // The limit ended the read of the body: `hubCodeOf` swallows the abort.
      if (
        limit.signal.aborted &&
        response.status !== 200 &&
        response.status !== 201
      ) {
        return "late"
      }
    } catch {
      return limit.signal.aborted ? "late" : "retry"
    } finally {
      clearTimeout(timer)
    }
    if (response.status === 200 || response.status === 201) return "sent"
    // The credential is gone or another kind: the line stops too, and a new
    // line resumes.
    if (response.status === 401 || response.status === 403) {
      log(`The hub refused the files of this runner: ${response.status}.`)
      return "pause"
    }
    // A refusal of the hub that a new try gives again: other bytes than the
    // id, over a limit, or no entry on the hub names the file any more. The
    // hub names each one with a code.
    if ([400, 409, 413].includes(response.status) && code !== null) {
      log(`The hub refused the file ${id}: ${shownCode(code)}.`)
      return "dropped"
    }
    // The error bodies of the hub are far under `CODE_LIMIT`: a body over
    // it is one of a proxy, but the log says so once, in case it is not.
    if ([400, 409, 413].includes(response.status) && cut && !cutLogged) {
      cutLogged = true
      log(
        `An answer ${response.status} to the put of the file ${id} had a body over ${CODE_LIMIT} bytes. The runner read no code in it, and tries the file again later.`,
      )
    }
    // The same status with no code of the hub: a proxy in front of it, whose
    // cap may change. The file stays, and goes after the others, up to
    // `PROXY_REFUSALS` times.
    if ([400, 409, 413].includes(response.status)) return "later"
    return "retry"
  }

  function add(ids: Iterable<string>): void {
    for (const id of ids) {
      if (queued.has(id)) continue
      store.hold(HUB_OWNER, id)
      queued.add(id)
      queue.push(id)
    }
    kick()
  }

  return {
    acked(entries) {
      if (stopped) return
      add(namedFiles(entries))
    },
    missing(ids) {
      if (stopped) return
      add(ids.filter((id) => !sent.has(id) && !lost.has(id)))
    },
    resume() {
      paused = false
      wake?.()
      kick()
    },
    forget() {
      generation += 1
      for (const id of queue) store.release(HUB_OWNER, id)
      queue.length = 0
      queued.clear()
      refusals.clear()
      lates.clear()
      sent.clear()
      lost.clear()
      // The put in flight ends. Its file goes back to no hold: the loop
      // finds the queue empty.
      abort.abort()
      abort = new AbortController()
      wake?.()
    },
    async stop() {
      stopped = true
      abort.abort()
      wake?.()
      await running
    },
    async idle() {
      while (running !== null) await running
    },
  }
}

/** Why the runner did not get the files of a command now: a try later may. */
export class HubFilesUnavailable extends Error {
  constructor(message: string) {
    super(message)
    this.name = "HubFilesUnavailable"
  }
}

/**
 * Gets the files that `command` names and the store lacks from the hub,
 * before the runner accepts the command (hub copy spec 5.10). `ready`: the
 * store holds each one. `refused`: the hub holds no such file, or its bytes
 * do not fit the id or a limit, so the runner refuses the command with
 * `attachment_unknown`. Throws `HubFilesUnavailable` when the hub did not
 * answer: the command waits in the mailbox for the next try.
 */
export async function fetchCommandFiles(
  command: unknown,
  options: {
    store: Pick<AttachmentStore, "open" | "put">
    hub: HubTarget
    fetch?: Fetch
    signal?: AbortSignal
  },
): Promise<{ kind: "ready" } | { kind: "refused"; reason: Refusal }> {
  const send = options.fetch ?? fetch
  for (const file of namedFileRefs(command)) {
    if ((await options.store.open(file.id)) !== null) continue
    let response: Response
    try {
      response = await send(`${options.hub.url}/v1/runner/files/${file.id}`, {
        headers: { Authorization: `Bearer ${options.hub.credential}` },
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
    } catch (error) {
      throw new HubFilesUnavailable(
        `The hub did not answer: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (response.status === 404) {
      await response.body?.cancel()
      return unknown(file.name ?? file.id, "The hub holds no such file.")
    }
    if (response.status !== 200 || response.body === null) {
      await response.body?.cancel()
      throw new HubFilesUnavailable(
        `The hub answered ${response.status} for a file.`,
      )
    }
    const header = response.headers.get("content-length")
    const length =
      header !== null && /^\d+$/.test(header) ? Number(header) : undefined
    // The store refuses a name that the upload refuses. The id is a good
    // name, and the thread host checks the names of the draft itself.
    const name =
      file.name !== null && nameIsValid(file.name) ? file.name : file.id
    try {
      await options.store.put(response.body, name, {
        expect: file.id,
        ...(length === undefined ? {} : { length }),
      })
    } catch (error) {
      if (error instanceof AttachmentRefused) {
        return unknown(name, error.message)
      }
      throw new HubFilesUnavailable(
        `The file of the hub did not reach the store: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  return { kind: "ready" }
}

function unknown(
  name: string,
  why: string,
): { kind: "refused"; reason: Refusal } {
  return {
    kind: "refused",
    reason: {
      code: REFUSAL.attachmentUnknown,
      message: `The file ${name} did not come from the hub. ${why}`,
    },
  }
}
