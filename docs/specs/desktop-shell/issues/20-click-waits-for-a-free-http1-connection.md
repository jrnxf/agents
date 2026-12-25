# A click waits about 20s for a free HTTP/1.1 connection

Status: open. The cause is measured on main 4c045c32, an older commit than 16bfeec55, and the fix waits for the owner's pick. Found in the repro of PR 835 (a deleted profile waits for approval).

Spec: [the desktop shell](../spec.md), section 5.10. It says: "Over HTTP/1.1, 5 thread streams and the list stream use all 6 connections, so a hub must serve HTTP/2 (section 2)." Section 8 lists "HTTP/2 on the hub" as work that waits on the sign-in spec or the hub copy spec.

## What happens

In the repro of PR 835, a click on "Approve removal" showed a spinner for about 20s.

- Resource Timing showed that the request waited 20.5s for a free browser connection.
- The server answered in 22ms.
- The repro served plain HTTP/1.1. The open event streams of the page took all of the connections that the browser gives one host.

The same wait is likely for "Approve", but nobody measured it. Nobody measured the wait on a real host either.

## The cause

Each browser tab holds two streams that do not close on their own:

- `GET /api/events`, from `useLiveRuns` (`web/src/api/sse.ts:458`), one per tab through `LiveRunsProvider` (`web/src/app/live-runs.tsx:25`). It stays open for the life of the tab.
- `GET /v1/threads/events`, the thread list stream (`chat/client/threads/wire.ts:237`, started at `web/src/api/thread-sources.ts:151`). It stays open for 10 to 12 min, and then the server ends it (`platform/http/routes/threads.ts:697-698` and `:717-719`) and the client opens it again.

A live run page adds `GET /api/runs/:id/events` (`web/src/api/session-source.ts:65`, through `useChatSession` at `web/src/routes/run.tsx:100`), open until the run ends. So three tabs, or two tabs on live run pages, take all 6 HTTP/1.1 connections of the origin. The next request waits until one stream closes. A plain `fetch` waits the same way, so the router is not the cause. No slow request holds a connection: the slowest took 53ms.

## Steps on main

1. Start the fake service with `FAKE_DELAY_MS=1000`. Each echo run then lasts about 23s.
2. Start two echo runs.
3. Open tab 1 on `/runs/<run 1>` and tab 2 on `/runs/<run 2>`.
4. In tab 1, click a thread row in the sidebar. Its `GET /api/runs/<id>` waits until a run ends.

For the long wait, open three tabs on `/` and click in one of them. Two tabs on `/` never wait.

## How long it waits

| Case | Clicks that waited | Median | Max |
|---|---|---|---|
| Dev, 2 tabs on `/` | 0 of 10 | 1ms | 3ms |
| Dev, 3 tabs on `/` | 10 of 10 | over 45s (the cap of the test) | over 45s |
| Preview, 3 tabs on `/` | 10 of 10 | over 30s (the cap of the test) | over 30s |
| Dev, 3 tabs, no cap | 1 of 1 | 11m9s | |
| Dev, 2 live run tabs | 7 of 10 over 1s | 5.2s | 10.2s |
| Preview, 2 live run tabs | 10 of 10 | 16.2s | 17.2s |

Each click on a live run page got its answer at the moment a run ended.

## The HTTP version

| Where | Version |
|---|---|
| Dev (Vite) | HTTP/1.1 |
| Preview (Bun.serve with no TLS) | HTTP/1.1, with no HTTP/2 over plain TCP |
| The packaged app's page | `app://` through `protocol.handle`, so the page uses no Chromium HTTP pool |
| A deployed host | Not measured. `docs/host.md:37` recommends HTTP/2 at the proxy |

Not measured: a real hub with threads (which opens more streams), other browsers, and the desktop app.

## What to do

The owner picks the fix. The options:

1. Serve HTTP/2 through a TLS proxy on each deployed host. Section 5.10 of the spec names this for the hub. Plain-HTTP and loopback use keep the cap.
2. Share one set of streams across all tabs of the origin: a SharedWorker, or a leader tab picked with Web Locks that passes events on with BroadcastChannel.
3. Merge the streams of a tab into one stream. About 5 tabs then fit, but the cap stays.
4. Move live data to a WebSocket, which uses a separate pool.
5. Close the streams of a hidden tab. This conflicts with alerts in a hidden window and the Dock badge.

No data exists on how well each option works in this app.

## Acceptance check

- With the steps above, a click in tab 1 gets its answer with no wait for a connection in Resource Timing.
- The same holds with three tabs on `/`.

## Tests

Picked with the fix. The bug name for its test: "a click waits behind the event streams for a free HTTP/1.1 connection".

## Dependencies

The owner's pick of an option.

<!--
Sources of each fact:
- The 20s spinner, the 20.5s connection wait, the 22ms server time, plain HTTP/1.1 in the repro, the event streams that take every connection: measured by the PR 835 writer in the repro (Resource Timing), on PR head 7435efc1.
- "The same wait is likely for Approve" and "not measured on a real host": the PR 835 writer's report says so.
- The section 5.10 quote: read, docs/specs/desktop-shell/spec.md:342 on origin/main 16bfeec55.
- "HTTP/2 on the hub" waits on the sign-in or hub copy spec: read, docs/specs/desktop-shell/spec.md:771 (section 8) on origin/main 16bfeec55.
- The two streams per tab, the live run stream, the 6-connection wait, plain fetch waits the same, slowest request 53ms: measured by the HTTP/1.1 click-wait measure on main 4c045c32, dev and preview, on a Linux build machine. File and line of each stream: read again on origin/main 16bfeec55 (web/src/api/sse.ts:458, web/src/app/live-runs.tsx:25 and :34, chat/client/threads/wire.ts:237, web/src/api/thread-sources.ts:151-153, web/src/api/session-source.ts:65, web/src/routes/run.tsx:100). The 10-12 min max age: read, platform/http/routes/threads.ts:697-698 and :717-719 on origin/main 16bfeec55.
- The steps and the wait table: measured, the same measure (10 runs per case, one uncapped run).
- HTTP versions of dev and preview: measured. The packaged app page and docs/host.md:37 (on origin/main 16bfeec55): read.
- The options: from the same measure report. None built or measured.
-->
