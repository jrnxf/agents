// The thread sources of the page (desktop shell spec 5.4 and 5.22, bridge
// issue item 9), and the one thread list of the window:
// - in the desktop shell, the runner of this Mac through the bridge
//   (`app://app/runner`), in a dev build too, because the thread view of the
//   shell reads the bridge and a fake row would open nothing;
// - in a dev build in the browser, the host threads of the service that the
//   Vite proxy reaches, plus the fake source in the page as the runner;
// - else the host threads of the service (issue 05 item 2).
// Each list of the app (the thin sidebar, the alerts, the Dock badge) reads
// `appThreadList()`, so the window follows each source once.
import {
  browserSources,
  createThreadList,
  shellSources,
  type Fetch,
  type SourceConfig,
  type StoragePort,
  type ThreadList,
} from "@jrnxf/agents/chat/client"
import { BRIDGE_PATH } from "@jrnxf/agents/chat/protocol"

import { APP_ORIGIN } from "../../../desktop/contract"
import { shell } from "../lib/shell"

import type { FakeSource } from "./fake-source"

/** The base URL of the fake source. Its `fetch` answers in the page. */
export const FAKE_BASE = "http://source.invalid"

let fake: Promise<FakeSource> | null = null

/**
 * The one fake source of a dev or test build. The thread view and the list
 * read the same one, so a change in it shows in both. A production build
 * never calls it, so Vite leaves it out of the bundle.
 */
export function fakeSource(): Promise<FakeSource> {
  // The import must sit in this branch: Vite drops it only from dead code.
  if (import.meta.env.DEV) {
    fake ??= import("./fake-source").then(({ createFakeSource }) => {
      const source = createFakeSource()
      // A dev check writes entries and states through it, from the console.
      Object.assign(globalThis, { fakeThreadSource: source })
      return source
    })
    return fake
  }
  return Promise.reject(new Error("A production build has no fake source."))
}

/** A request of the protocol client, sent to the runner through the bridge. */
export async function toBridge(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const read = request.method === "GET" || request.method === "HEAD"
  return fetch(`${APP_ORIGIN}${BRIDGE_PATH}${url.pathname}${url.search}`, {
    method: request.method,
    headers: request.headers,
    signal: request.signal,
    ...(read ? {} : { body: await request.arrayBuffer() }),
  })
}

/** Which sources the window reads, by where it runs. */
export function threadSources(
  origin: string,
  build: { dev: boolean; inShell: boolean },
): SourceConfig[] {
  if (build.inShell) return shellSources(APP_ORIGIN)
  const host = browserSources(origin)
  if (!build.dev) return host
  return [...host, { key: "runner", kind: "runner", baseUrl: FAKE_BASE }]
}

/** The network, and in a dev build the fake source under its base URL. */
const windowFetch: Fetch = async (input, init) => {
  if (import.meta.env.DEV && input.startsWith(`${FAKE_BASE}/`)) {
    const source = await fakeSource()
    return source.fetch(new Request(input, init))
  }
  return fetch(input, init)
}

/** The local marks live in `localStorage`. A refusal loses this session's. */
export const windowStorage: StoragePort = {
  get(key) {
    try {
      return window.localStorage.getItem(key)
    } catch {
      return null
    }
  },
  set(key, value) {
    try {
      window.localStorage.setItem(key, value)
    } catch {
      // A private window or a full store: the marks stay in memory.
    }
  },
}

let list: ThreadList | null = null

/**
 * The thread list of the window. It starts at the first call and follows
 * for good: a hidden window keeps its alerts and its Dock badge.
 */
export function appThreadList(): ThreadList {
  if (list !== null) return list
  const threads = createThreadList({
    sources: threadSources(window.location.origin, {
      dev: import.meta.env.DEV,
      inShell: shell !== undefined,
    }),
    storage: windowStorage,
    fetch: windowFetch,
  })
  list = threads
  void threads.start(new AbortController().signal)
  return threads
}
