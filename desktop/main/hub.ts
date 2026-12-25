// The hub of the Mac app (sign-in spec 5.7, issue 10). The main process
// pairs this Mac with a hub, keeps the device credential, and serves the hub
// to the window on app://app/hub/ (bridge.ts). The renderer never gets the
// credential: no IPC answer, no preload global and no storage of the window
// holds it. The window reads the hub through the bridge, which adds the
// credential as a bearer.
//
// One step of the owner pairs both: with the device credential, the main
// process makes a pairing of the kind runner, and gives its code and the hub
// URL to its own runner (`PUT /v1/hub` on the socket, issue 09). The runner
// redeems it, so the runner credential never passes through the app.
//
// Where the credential lives: a file of the data folder, sealed with
// `safeStorage`, which keeps its key in the Keychain. Only a package that
// runs for the owner uses it. A dev build and each hidden check seal with a
// key of the process, in memory: the file holds no plain credential either,
// and no check can raise a Keychain prompt, which is a window. The login
// item (login.ts) draws the same line. When the system store is not there,
// such as a Linux with no password store, the app keeps no credential and
// refuses the pairing (spec 5.7: never in plain text). The memory box writes
// a file of its own name, so a dev build never writes over or removes the
// pairing of the package.
//
// AGENTS_DESKTOP_HUB_CA names a PEM file of a certificate that the hub agent
// trusts too, for the fake hub of the hidden check. Only the hidden mode
// reads it.

import {
  ACCESS_REFUSAL,
  pairingSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  redeemAnswerSchema,
  runnerHubSchema,
  sourceInfoSchema,
} from "@jrnxf/agents/chat/protocol"
import { app, safeStorage } from "electron"
import { execFile } from "node:child_process"
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto"
import { readFileSync } from "node:fs"
import { open, readFile, rename, rm } from "node:fs/promises"
import {
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
} from "node:http"
import { Agent, request as httpsRequest } from "node:https"
import { hostname } from "node:os"
import { join } from "node:path"
import { rootCertificates } from "node:tls"
import { z } from "zod"

import {
  type HubLeaveResult,
  type HubPairResult,
  type HubReadResult,
  type HubRunnerState,
  type HubState,
} from "../contract"
import { APP_NAME } from "../identity"
import { hubBridge, runnerSocket, type HubAccess } from "./bridge"
import { type Feature } from "./feature"

/** The file of the sealed pairing, in the data folder of the app. */
export const HUB_FILE = "hub-access.json"

/** The file of the memory box: a dev build and the hidden check. */
export const HUB_DEV_FILE = "hub-access.dev.json"

/** The Linux stores of `safeStorage` that keep the key in a password store. */
const LINUX_STORES = new Set([
  "gnome_libsecret",
  "kwallet",
  "kwallet5",
  "kwallet6",
])

/** How long one request of the main process to the hub or the runner may take. */
const CALL_TIMEOUT_MS = 10_000

/** The most characters of a hub name that a pairing keeps. */
const HUB_NAME_MAX = 100

/** The most bytes of an answer that the main process reads. */
const MAX_ANSWER_BYTES = 1024 * 1024

/** Seals a text, so the file of the data folder holds no plain secret. */
export type SecretBox = {
  /**
   * The key outlives the process: a file that does not open is a fault, not
   * a file of an earlier run.
   */
  durable: boolean
  /** Null when the box can keep a secret, or why it cannot. */
  unavailable(): Promise<string | null>
  seal(text: string): Promise<Buffer>
  /** `stale`: seal it again, as the key changed. */
  open(sealed: Buffer): Promise<{ text: string; stale: boolean }>
}

/** `safeStorage`: the key lives in the Keychain of the Mac. */
function systemBox(): SecretBox {
  return {
    durable: true,
    async unavailable() {
      // With no password store, Linux seals with a key that is the same on
      // each computer: that is plain text. Only a store that keeps the key
      // counts, so a new or unknown backend is refused too.
      if (
        process.platform === "linux" &&
        !LINUX_STORES.has(safeStorage.getSelectedStorageBackend())
      ) {
        return "the system has no password store"
      }
      return (await safeStorage.isAsyncEncryptionAvailable())
        ? null
        : "the system store is not available"
    },
    seal: (text) => safeStorage.encryptStringAsync(text),
    async open(sealed) {
      const { result, shouldReEncrypt } =
        await safeStorage.decryptStringAsync(sealed)
      return { text: result, stale: shouldReEncrypt }
    },
  }
}

/**
 * AES-256-GCM with a random key of this process, in memory only. A pairing
 * lasts as long as the process. For a dev build and the hidden check.
 */
function memoryBox(): SecretBox {
  const key = randomBytes(32)
  return {
    durable: false,
    unavailable: () => Promise.resolve(null),
    seal(text) {
      const iv = randomBytes(12)
      const cipher = createCipheriv("aes-256-gcm", key, iv)
      const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()])
      return Promise.resolve(Buffer.concat([iv, cipher.getAuthTag(), body]))
    },
    open(sealed) {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        sealed.subarray(0, 12),
      )
      decipher.setAuthTag(sealed.subarray(12, 28))
      const text = Buffer.concat([
        decipher.update(sealed.subarray(28)),
        decipher.final(),
      ]).toString("utf8")
      return Promise.resolve({ text, stale: false })
    },
  }
}

/** The system store only for a package that runs for the owner. */
function boxOf(hidden: boolean): SecretBox {
  const own =
    app.isPackaged && !hidden && process.env.AGENTS_DESKTOP_DATA === undefined
  return own ? systemBox() : memoryBox()
}

/** What the sealed file holds. The credential never leaves this module. */
const pairingFileSchema = z.object({
  /** The origin of the hub, such as `https://hub.example.com`. */
  url: z.string(),
  hub: z.object({ id: z.string().min(1), name: z.string() }),
  /** The public id of the device credential on the hub. */
  credentialId: z.string(),
  /** `agd_…`. */
  credential: z.string().startsWith("agd_"),
  /** Ms since the epoch. */
  pairedAt: z.number(),
})
type HubPairing = z.infer<typeof pairingFileSchema>

const sealedFileSchema = z.object({
  version: z.literal(1),
  /** The pairing as JSON, sealed, in base64. */
  sealed: z.string().min(1),
})

/** The URL of a hub. A link of the hub gives the same origin. */
const hubUrlSchema = z.url({ protocol: /^https$/ })

/** The body of `pairHub`. */
const pairInputSchema = z.object({
  url: hubUrlSchema,
  code: z.string().trim().min(1).max(64),
})

/** One answer of the hub or the runner: the status and the JSON body. */
type Answer = { status: number; body: unknown }

/** Thrown when the hub or the runner cannot be reached. */
class Unreachable extends Error {}

function textOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The code of an error answer: `{ error: { code } }` or `{ code }`. */
function codeOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null
  const record = body as { code?: unknown; error?: { code?: unknown } }
  const code = record.error?.code ?? record.code
  return typeof code === "string" ? code : null
}

/**
 * Sends one request, and reads the answer as JSON. The request follows no
 * redirect: Node gives a 3xx as the answer, and no caller reads it as a
 * success.
 */
function exchange(
  make: (headers: Record<string, string>) => ClientRequest,
  body?: unknown,
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const request = make({
      [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
      accept: "application/json",
      ...(payload === undefined
        ? {}
        : {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(payload)),
          }),
    })
    const timer = setTimeout(() => {
      request.destroy(new Error(`no answer in ${CALL_TIMEOUT_MS}ms`))
    }, CALL_TIMEOUT_MS)
    request.on("error", (error) => {
      clearTimeout(timer)
      reject(new Unreachable(textOf(error)))
    })
    request.on("response", (answer: IncomingMessage) => {
      const chunks: Buffer[] = []
      let size = 0
      answer.on("data", (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_ANSWER_BYTES) {
          request.destroy(new Error("the answer is too large"))
          return
        }
        chunks.push(chunk)
      })
      answer.on("end", () => {
        clearTimeout(timer)
        const text = Buffer.concat(chunks).toString("utf8")
        let parsed: unknown = null
        try {
          parsed = text === "" ? null : JSON.parse(text)
        } catch {
          // Not JSON: the callers read the status.
        }
        resolve({ status: answer.statusCode ?? 502, body: parsed })
      })
      answer.on("error", (error) => {
        clearTimeout(timer)
        reject(new Unreachable(textOf(error)))
      })
    })
    request.end(payload)
  })
}

/** A 401 of the hub itself: it does not hold the credential. */
function refusesCredential(answer: Answer): boolean {
  return (
    answer.status === 401 &&
    codeOf(answer.body) === ACCESS_REFUSAL.signinRequired
  )
}

/**
 * The computer name of the Mac (`scutil --get ComputerName`), as the runner
 * reads it (runner/identity.ts), or the host name of the OS.
 */
function computerName(): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      "/usr/sbin/scutil",
      ["--get", "ComputerName"],
      { timeout: 2000 },
      (error, stdout) => {
        const name = String(stdout).trim()
        resolve(error === null && name !== "" ? name : hostname())
      },
    )
  })
}

/** The name of this device on the hub: "tiller on <computer name>". */
async function deviceName(): Promise<string> {
  // The hub takes 100 characters, and no control or format character.
  const computer = (await computerName())
    .replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .trim()
  return `${APP_NAME} on ${computer || "this Mac"}`.slice(0, 100)
}

/** The agent of the hub: HTTPS, its own pool, no limit of 6 connections. */
function hubAgent(hidden: boolean): Agent {
  const caFile = hidden ? process.env.AGENTS_DESKTOP_HUB_CA : undefined
  const ca =
    caFile === undefined || caFile === ""
      ? undefined
      : [...rootCertificates, readFileSync(caFile, "utf8")]
  return new Agent({ keepAlive: true, ...(ca === undefined ? {} : { ca }) })
}

function log(message: string): void {
  console.log(`[hub] ${message}`)
}

/** One request to the runner of this Mac, on its socket. */
function toRunner(
  method: string,
  path: string,
  body?: unknown,
): Promise<Answer> {
  return exchange(
    (headers) =>
      httpRequest({
        socketPath: runnerSocket(),
        method,
        path,
        headers,
        agent: false,
      }),
    body,
  )
}

/** The hub state of the runner of this Mac. */
async function runnerState(): Promise<HubRunnerState> {
  try {
    const answer = await toRunner("GET", "/v1/hub")
    const parsed = runnerHubSchema.safeParse(answer.body)
    if (answer.status !== 200 || !parsed.success) {
      return { state: "unreachable" }
    }
    const hub = parsed.data
    if (hub.state === "paired") {
      return { state: "paired", url: hub.url, line: hub.line }
    }
    if (hub.state === "refused") {
      return { state: "refused", url: hub.url, code: hub.code }
    }
    return { state: "none" }
  } catch {
    return { state: "unreachable" }
  }
}

export type Hub = {
  state(): Promise<HubState>
  read(url: unknown): Promise<HubReadResult>
  pair(url: unknown, code: unknown): Promise<HubPairResult>
  leave(): Promise<HubLeaveResult>
  /** The origin and the credential, for the bridge only. */
  access(): Promise<HubAccess | null>
  /** The bridge saw this status from the hub, to a request with `access`. */
  saw(status: number, access: HubAccess): void
  agent: Agent
}

export function openHub(options: { dataDir: string; hidden: boolean }): Hub {
  const box = boxOf(options.hidden)
  const file = join(options.dataDir, box.durable ? HUB_FILE : HUB_DEV_FILE)
  const agent = hubAgent(options.hidden)

  /** The pairing in memory: undefined until the first read of the file. */
  let current: HubPairing | null | undefined
  /**
   * Why the file of a durable box does not open, or null. A pairing never
   * writes over it: leave() removes it first.
   */
  let unopened: string | null = null
  /** The hub answered 401 to the credential: it removed this Mac. */
  let refused = false
  /** A check of a 401 that the bridge saw runs. */
  let checking = false

  let queue: Promise<unknown> = Promise.resolve()
  function serial<T>(change: () => Promise<T>): Promise<T> {
    const next = queue.then(change, change)
    queue = next.catch(() => undefined)
    return next
  }

  /** One request to the hub. The URL keeps the origin of the hub. */
  function toHub(
    origin: string,
    path: string,
    init: { method?: string; credential?: string; body?: unknown } = {},
  ): Promise<Answer> {
    const url = new URL(path, origin)
    if (url.origin !== origin || url.protocol !== "https:") {
      return Promise.reject(new Error(`${path} leaves the hub.`))
    }
    return exchange(
      (headers) =>
        httpsRequest(url, {
          method: init.method ?? "GET",
          agent,
          headers: {
            ...headers,
            ...(init.credential === undefined
              ? {}
              : { authorization: `Bearer ${init.credential}` }),
          },
        }),
      init.body,
    )
  }

  async function write(pairing: HubPairing): Promise<void> {
    const sealed = await box.seal(JSON.stringify(pairing))
    const text = JSON.stringify({
      version: 1,
      sealed: sealed.toString("base64"),
    })
    const temp = `${file}.${randomUUID()}.tmp`
    try {
      const handle = await open(temp, "wx", 0o600)
      try {
        await handle.writeFile(text)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(temp, file)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined)
      throw error
    }
  }

  /** The pairing of the file, or null. A file that does not open is none. */
  async function load(): Promise<HubPairing | null> {
    if (current !== undefined) return current
    let text: string
    try {
      text = await readFile(file, "utf8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        const why = textOf(error)
        log(`cannot read the pairing: ${why}`)
        if (box.durable) unopened = why
      }
      current = null
      return current
    }
    let opened
    try {
      const { sealed } = sealedFileSchema.parse(JSON.parse(text))
      opened = await box.open(Buffer.from(sealed, "base64"))
      current = pairingFileSchema.parse(JSON.parse(opened.text))
    } catch (error) {
      // A key of another process, or a file that is not a pairing. A parse
      // error is named, not shown: its text can quote the opened secret.
      const why =
        error instanceof z.ZodError || error instanceof SyntaxError
          ? "not a pairing"
          : textOf(error)
      log(`the pairing does not open, so this Mac has no hub: ${why}`)
      // The memory box never opens the file of an earlier run: that is no
      // fault, and a new pairing writes over it.
      if (box.durable) unopened = why
      current = null
      return current
    }
    if (opened.stale) {
      // The old seal still opens, so a failed write keeps the pairing.
      await write(current).catch((error: unknown) => {
        log(`cannot seal the pairing again: ${textOf(error)}`)
      })
    }
    return current
  }

  /**
   * `DELETE /v1/devices/current`: the hub removes this credential. True when
   * the hub holds it no more: a 2xx, or a 401 of the hub itself, as it
   * refuses the credential already. A 401 of a proxy in front of the hub
   * says nothing of the credential.
   */
  async function removeDevice(pairing: HubPairing): Promise<boolean> {
    try {
      const answer = await toHub(pairing.url, "/v1/devices/current", {
        method: "DELETE",
        credential: pairing.credential,
      })
      log(`the hub ${pairing.url} answered ${answer.status} to the removal`)
      return (
        (answer.status >= 200 && answer.status < 300) ||
        refusesCredential(answer)
      )
    } catch (error) {
      log(`the hub ${pairing.url} could not be reached: ${textOf(error)}`)
      return false
    }
  }

  /**
   * `GET /v1/info` of a hub: its id and name. It must be a hub that speaks
   * the protocol of this app, as a pairing with another one cannot work.
   */
  async function readInfo(origin: string): Promise<HubReadResult> {
    let info: Answer
    try {
      info = await toHub(origin, "/v1/info")
    } catch (error) {
      log(`the hub ${origin} could not be reached: ${textOf(error)}`)
      return {
        ok: false,
        code: "hub_unreachable",
        message: `${origin} could not be reached.`,
      }
    }
    const source = sourceInfoSchema.safeParse(info.body)
    if (info.status !== 200 || !source.success || source.data.kind !== "hub") {
      return {
        ok: false,
        code: "not_a_hub",
        message: `${origin} is not a hub.`,
      }
    }
    const { min, max } = source.data.versions
    if (PROTOCOL_VERSION < min || PROTOCOL_VERSION > max) {
      log(`the hub ${origin} speaks versions ${min} to ${max}`)
      return {
        ok: false,
        code: "version_unsupported",
        message:
          PROTOCOL_VERSION < min
            ? "The hub is newer than this app. Update the app."
            : "The hub is older than this app. Update the hub.",
      }
    }
    // A pairing file with an empty id would not parse at the next start.
    if (source.data.id === "") {
      return {
        ok: false,
        code: "not_a_hub",
        message: `${origin} is not a hub.`,
      }
    }
    return {
      ok: true,
      hub: {
        id: source.data.id,
        name: Array.from(source.data.name).slice(0, HUB_NAME_MAX).join(""),
      },
    }
  }

  async function read(rawUrl: unknown): Promise<HubReadResult> {
    const url = hubUrlSchema.safeParse(rawUrl)
    if (!url.success) {
      return {
        ok: false,
        code: "body_invalid",
        message: "Give the https URL of a hub.",
      }
    }
    return readInfo(new URL(url.data).origin)
  }

  async function state(): Promise<HubState> {
    const [pairing, runner] = await Promise.all([load(), runnerState()])
    if (pairing === null) return { state: "none", runner }
    return {
      state: "paired",
      url: pairing.url,
      hub: { id: pairing.hub.id, name: pairing.hub.name },
      device: refused ? "refused" : "paired",
      runner,
    }
  }

  /**
   * A pairing of the kind runner, with the device credential, and its code
   * to the runner. Null when the runner paired, or what went wrong.
   */
  async function pairRunner(
    pairing: HubPairing,
  ): Promise<{ code: string; message: string } | null> {
    let code: string
    try {
      const answer = await toHub(pairing.url, "/v1/pairings", {
        method: "POST",
        credential: pairing.credential,
        body: { kind: "runner" },
      })
      const made = pairingSchema.safeParse(answer.body)
      if (
        answer.status !== 201 ||
        !made.success ||
        made.data.kind !== "runner"
      ) {
        log(`the hub answered ${answer.status} to the pairing of the runner`)
        return {
          code: "hub_refused",
          message: `The hub answered ${answer.status} to the pairing of the runner.`,
        }
      }
      code = made.data.code
    } catch (error) {
      log(`the hub ${pairing.url} could not be reached: ${textOf(error)}`)
      return {
        code: "hub_unreachable",
        message: "The hub could not be reached.",
      }
    }
    try {
      const answer = await toRunner("PUT", "/v1/hub", {
        url: pairing.url,
        code,
      })
      if (answer.status === 200) return null
      const refusal = codeOf(answer.body) ?? "runner_refused"
      log(`the runner answered ${answer.status} ${refusal} to the pairing`)
      return {
        code: refusal,
        message: `The runner answered ${answer.status} to the pairing.`,
      }
    } catch (error) {
      log(`the runner could not be reached: ${textOf(error)}`)
      return {
        code: "runner_unreachable",
        message: "The runner does not answer on its socket.",
      }
    }
  }

  async function pair(
    rawUrl: unknown,
    rawCode: unknown,
  ): Promise<HubPairResult> {
    const input = pairInputSchema.safeParse({ url: rawUrl, code: rawCode })
    if (!input.success) {
      return {
        ok: false,
        code: "body_invalid",
        message: "Give the https URL of a hub and a pairing code.",
      }
    }
    const origin = new URL(input.data.url).origin
    // Each check goes before the redeem, so a Mac that cannot keep the
    // credential does not use up the code.
    const why = await box.unavailable()
    if (why !== null) {
      log(`refused a pairing: ${why}`)
      return {
        ok: false,
        code: "store_unavailable",
        message: `This Mac cannot keep the credential safe: ${why}.`,
      }
    }
    const old = await load()
    if (unopened !== null) {
      // It may hold a credential that a fix of the system store opens
      // again, so only the owner removes it.
      log(`refused a pairing: the pairing file does not open: ${unopened}`)
      return {
        ok: false,
        code: "store_unopened",
        message: `This Mac has a pairing that does not open (${unopened}). Leave the hub to remove it, then pair again.`,
      }
    }

    const source = await readInfo(origin)
    if (!source.ok) return source

    let redeem: Answer
    try {
      redeem = await toHub(origin, "/v1/pair/redeem", {
        method: "POST",
        body: {
          code: input.data.code,
          kind: "device",
          client: "mac-app",
          name: await deviceName(),
        },
      })
    } catch (error) {
      log(`the hub ${origin} could not be reached: ${textOf(error)}`)
      return {
        ok: false,
        code: "hub_unreachable",
        message: `${origin} could not be reached.`,
      }
    }
    if (redeem.status !== 200) {
      const code = codeOf(redeem.body)
      log(`the hub ${origin} refused the pairing: ${redeem.status} ${code}`)
      if (code === "pairing_invalid" || code === "pairing_limit") {
        return {
          ok: false,
          code,
          message:
            code === "pairing_limit"
              ? "Too many wrong codes. Wait a minute."
              : "The code is wrong, used or ended. Make a new one.",
        }
      }
      return {
        ok: false,
        code: "hub_refused",
        message: `${origin} answered ${redeem.status}.`,
      }
    }
    const answer = redeemAnswerSchema.safeParse(redeem.body)
    const credential = answer.success ? answer.data.credential : undefined
    if (
      !answer.success ||
      answer.data.kind !== "device" ||
      credential === undefined ||
      !credential.startsWith("agd_")
    ) {
      return {
        ok: false,
        code: "hub_refused",
        message: `${origin} gave no device credential.`,
      }
    }

    const next: HubPairing = {
      url: origin,
      hub: source.hub,
      credentialId: answer.data.id,
      credential,
      pairedAt: Date.now(),
    }
    try {
      await write(next)
    } catch (error) {
      log(`cannot keep the pairing: ${textOf(error)}`)
      // The hub must not keep a credential that no one holds.
      await removeDevice(next)
      return {
        ok: false,
        code: "store_failed",
        message: "This Mac could not keep the pairing.",
      }
    }
    current = next
    refused = false
    log(`paired with the hub ${next.hub.name} at ${origin}`)
    const runner = await pairRunner(next)
    // The old credential of another hub, or of the same hub, goes: one
    // credential for each device (spec rule 2).
    if (old !== null && old.credentialId !== next.credentialId) {
      await removeDevice(old)
    }
    return {
      ok: true,
      hub: await state(),
      ...(runner === null ? {} : { runner }),
    }
  }

  async function leave(): Promise<HubLeaveResult> {
    const old = await load()
    // A file that does not open may hold a credential that the hub keeps,
    // and the app cannot name it to remove it.
    const lost = unopened !== null
    // The file goes first, so a hub that hangs or is gone keeps no pairing
    // on this Mac. The credential stays in memory for the removal.
    await rm(file, { force: true })
    current = null
    unopened = null
    refused = false
    let hubRemoved = !lost
    if (old !== null) {
      log(`left the hub ${old.hub.name} at ${old.url}`)
      hubRemoved = await removeDevice(old)
    }
    // One step of the owner paired both, so one step removes both. With no
    // pairing file on this Mac, the app did not pair the runner, so a runner
    // that the owner paired by hand stays.
    if (old !== null || lost) {
      try {
        const answer = await toRunner("DELETE", "/v1/hub")
        log(`the runner answered ${answer.status} to the removal`)
      } catch (error) {
        log(`the runner could not be reached: ${textOf(error)}`)
      }
    }
    return { ...(await state()), hubRemoved }
  }

  return {
    state,
    read,
    pair: (url, code) => serial(() => pair(url, code)),
    leave: () => serial(leave),
    async access() {
      const pairing = await load()
      return pairing === null
        ? null
        : {
            origin: pairing.url,
            credential: pairing.credential,
            credentialId: pairing.credentialId,
          }
    },
    saw(status, access) {
      // A 401 to the credential of an earlier pairing says nothing of the
      // one that took its place.
      if (
        status !== 401 ||
        refused ||
        checking ||
        current?.credential !== access.credential
      ) {
        return
      }
      // The bridge passes the body to the window, so the app asks once
      // itself: a 401 of a proxy is no removal.
      checking = true
      void toHub(access.origin, "/v1/devices", {
        credential: access.credential,
      })
        .then((answer) => {
          if (
            refusesCredential(answer) &&
            current?.credential === access.credential
          ) {
            refused = true
            log("the hub refused the credential: it removed this Mac")
          }
        })
        .catch((error: unknown) => {
          log(`the hub ${access.origin} could not be reached: ${textOf(error)}`)
        })
        .finally(() => {
          checking = false
        })
    },
    agent,
  }
}

let hub: Hub | null = null

/**
 * The handler of app://app/hub/ for the scheme. The scheme starts before the
 * features, so it reads the hub when a request comes: none before the start.
 */
export const shellHubBridge = hubBridge({
  access: () => hub?.access() ?? Promise.resolve(null),
  agent: () => hub?.agent ?? null,
  saw: (status, access) => hub?.saw(status, access),
})

export const hubFeature: Feature = {
  name: "hub",
  handlers: {
    getHub: () => hub?.state() ?? { state: "none", runner: { state: "none" } },
    readHub: (_context, url) =>
      hub?.read(url) ?? {
        ok: false,
        code: "not_ready",
        message: "The app is starting.",
      },
    pairHub: (_context, url, code) =>
      hub?.pair(url, code) ?? {
        ok: false,
        code: "not_ready",
        message: "The app is starting.",
      },
    leaveHub: () =>
      hub?.leave() ?? {
        state: "none",
        runner: { state: "none" },
        hubRemoved: false,
      },
  },
  start(context) {
    hub = openHub({ dataDir: context.dataDir, hidden: context.hidden })
  },
}
