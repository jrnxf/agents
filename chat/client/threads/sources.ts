// The source list (desktop shell spec 5.22): the sources that the app reads,
// each with its base URL, its kind, its info from `GET /v1/info` and its
// connection state. The shell has the runner of this Mac, and a hub once
// one is paired. The browser build has one host-thread source (spec 5.4).
import type { SourceInfo } from "../../protocol"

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
   * The source serves `PUT /v1/threads/:thread/seen`. No source does yet
   * (protocol question 7.5), so the app keeps a local seen mark only.
   */
  seenPath?: boolean
}

/**
 * - `connecting`: the stream has not reached `live` yet.
 * - `open`: the list is read, and its stream is live.
 * - `retrying`: a read failed, and the app tries again.
 * - `refused`: the source refused the version of the app, or answered a
 *   4xx that a new try does not change (such as 401 or 404). The app stops
 *   and shows `problem`.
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
}

export function initialSourceState(config: SourceConfig): SourceState {
  return {
    config,
    info: null,
    connection: "connecting",
    loaded: false,
    problem: null,
  }
}

/** The path of the bridge in the window of the shell (spec 5.3). */
export const BRIDGE_PATH = "/runner"

/**
 * The sources of the shell: the runner through the bridge of the app
 * origin. A paired hub joins the list when the sign-in spec lands.
 */
export function shellSources(origin: string): SourceConfig[] {
  return [{ key: "runner", kind: "runner", baseUrl: `${origin}${BRIDGE_PATH}` }]
}

/** The sources of the browser build: the host threads of the service. */
export function browserSources(origin: string): SourceConfig[] {
  return [{ key: "host", kind: "host", baseUrl: origin }]
}
