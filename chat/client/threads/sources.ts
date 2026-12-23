// The source list (desktop shell spec 5.22): the sources that the app reads,
// each with its base URL, its kind, its info from `GET /v1/info` and its
// connection state. The shell has the runner of this Mac, and a hub once
// one is paired. The browser build has one host-thread source (spec 5.4).
import { BRIDGE_PATH, type RunnerReason, type SourceInfo } from "../../protocol"

/**
 * - `runner`: the runner of this Mac, through the bridge.
 * - `hub`: a paired hub. The sign-in spec says what a request to it carries,
 *   so the shell keeps its place and sends nothing yet (spec 5.4).
 * - `host`: the host threads of the browser build, from the host API.
 */
export type SourceKind = "runner" | "hub" | "host"

export type SourceConfig = {
  /** A name that is unique in the list, such as `runner` or `host`. */
  key: string
  kind: SourceKind
  /** The base URL of the paths, such as `app://app/runner`. */
  baseUrl: string
  /**
   * The source serves `PUT /v1/threads/:thread/seen` (protocol 5.16). The
   * app keeps its local seen mark as well, and takes the larger.
   */
  seenPath?: boolean
}

/**
 * - `connecting`: the stream has not reached `live` yet.
 * - `open`: the list is read, and its stream is live.
 * - `retrying`: a read failed, and the app tries again.
 * - `refused`: the source refused the version of the app, or answered a
 *   4xx that a new try does not change (such as 401 or 404). The app stops
 *   and shows `problem`. A 401 with the code `signin_required` also sets
 *   `signinRequired`, and the other sources go on: the shell keeps the
 *   runner threads.
 */
export type SourceConnection = "connecting" | "open" | "retrying" | "refused"

export type SourceState = {
  config: SourceConfig
  /** Null until `GET /v1/info` answers. The host source has none. */
  info: SourceInfo | null
  connection: SourceConnection
  /** The source gave its whole list once: the rows can leave their skeleton. */
  loaded: boolean
  /** The words of the last failure, or null. */
  problem: string | null
  /**
   * Why the runner does not answer: the reason of the last 503 of the
   * bridge (spec 5.5). Null once the source answers again.
   */
  reason: RunnerReason | null
  /** `GET /v1/info` answered once: a `starting` is then a restart. */
  answered: boolean
  /**
   * When the source stopped answering, in ms: the first failure after the
   * last answer. Null while it answers.
   */
  downSince: number | null
  /** The side that must update so the app reads the source, or null. */
  update: "app" | "source" | null
  /**
   * The source answered 401 with the code `signin_required`: this device
   * holds no valid credential for it, as after a removal from the hub
   * (sign-in spec 5.11). Another 401 does not set it. The connection is
   * `refused`, and each screen that reads the source says "This device was
   * removed from the hub. Pair again."
   */
  signinRequired: boolean
}

export function initialSourceState(config: SourceConfig): SourceState {
  return {
    config,
    info: null,
    connection: "connecting",
    loaded: false,
    problem: null,
    reason: null,
    answered: false,
    downSince: null,
    update: null,
    signinRequired: false,
  }
}

/**
 * The sources of the shell: the runner through the bridge of the app
 * origin. A paired hub joins the list when the sign-in spec lands.
 */
export function shellSources(origin: string): SourceConfig[] {
  return [
    {
      key: "runner",
      kind: "runner",
      baseUrl: `${origin}${BRIDGE_PATH}`,
      seenPath: true,
    },
  ]
}

/** The sources of the browser build: the host threads of the service. */
export function browserSources(origin: string): SourceConfig[] {
  return [{ key: "host", kind: "host", baseUrl: origin }]
}

/** A source of the hub refused this device: it must pair again. */
export function hubRefusedDevice(sources: readonly SourceState[]): boolean {
  return sources.some(
    (source) =>
      source.config.kind !== "runner" &&
      source.connection === "refused" &&
      source.signinRequired,
  )
}
