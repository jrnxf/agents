# Spec: the hub copy and the mailbox

Status: a draft. The owner's review of it is open. Section 6.1 holds five choices that are costly to undo, each marked "Open: the owner picks". Section 6.2 holds the choices that this draft takes. No issue files exist yet. They come after the owner's picks.
Date: 2026-12-21.

This is one of the eight specs of decision [0014](../../decisions/0014-thread-system-plan.md), item 1. The layout is in [the issue tracker note](../../agents/issue-tracker.md). It builds on the [sign-in draft](../sign-in/spec.md) (branch `docs/sign-in-spec`) and uses its credentials as they are.

## 1. Objective

Decision [0007](../../decisions/0007-the-runner-owns-its-threads.md) says that the runner owns its threads, and that the hub keeps a copy and a mailbox. The protocol spec gives the frames and the pure rules of the copy and the mailbox (its sections 5.6 and 5.7). It leaves the rest to this spec: the transport of the line, the reconnect, an older runner on a newer hub, the copy in Postgres, the routes that serve it, the expiry of the mailbox, push, and the data of the phone screens and of Machines.

The build of this spec adds the hub side in `platform/`, the line client in `runner/`, and a new source in `chat/client/threads/`. It asks the protocol spec for four small additions (section 5.13).

The spec is a success when all of these are true:

1. A Mac thread shows on the phone through the hub. A new entry reaches the phone within 2s while the line is open.
2. The Mac sleeps. The phone still reads each thread of the Mac up to its last copied entry.
3. A message from the phone to a Mac that sleeps waits in the mailbox. The phone shows it as waiting and can take it back. The Mac takes it when it wakes, in order, once.
4. A dropped line, a restart of the hub and a sleep of the Mac lose no entry and repeat no command.
5. The phone gets a push when a thread needs the owner.

## 2. Facts

### 2.1 The protocol and the runner

| Fact | Where |
|---|---|
| The frames of the line are zod schemas: `hello`, `welcome`, `index`, `want`, `entries`, `ack`, `state`, `watch`, `delta`, `snapshot`, `command`, `receipt`, `gone`, `ping`, `pong`. Each object is loose, so a side keeps a field that it does not know. "These schemas hold over any transport: a WebSocket or HTTP" | `chat/protocol/line.ts` (206 lines) |
| A batch holds at most 500 entries and 1,000,000 bytes (`MAX_BATCH_ENTRIES`, `MAX_BATCH_BYTES`) | `chat/protocol/line.ts` |
| The rules of the copy are pure functions: `followIndex`, `followEntries`, `nextBatch`. A contract test copies a log with a drop in the middle and uses no socket | `chat/protocol/copy.ts` (244 lines), `chat/protocol/copy.contract.test.ts` (417 lines) |
| The mailbox is a pure function `moveMailbox` with five states: `waiting`, `sent`, `accepted`, `refused`, `taken_back`. Only `waiting`, `sent` and `refused` stay in the list. A `drop` puts each sent command with no receipt back to `waiting`, in its place | `chat/protocol/mailbox.ts` (268 lines) |
| The answer to `POST /v1/threads/:thread/commands` is a receipt, or `{ command, state: "waiting" }` "because the line of the runner is closed" | `chat/protocol/mailbox.ts` (`commandAnswerSchema`) |
| `hello` holds one version, the runner id and its name. `welcome` holds one version | `chat/protocol/line.ts` |
| The `owner` of a thread on the hub holds `runner`, `open` and `heardAt`. It has no name, so the phone says "the Mac" | `chat/protocol/thread.ts` (`threadOwnerSchema`), [thread screens spec](../thread-screens/spec.md) section 5.10 |
| A command and a `user.message` name no device. So "From your phone" waits on a gap | Thread screens spec section 5.10 |
| The runner has no hub code yet. Its thread host says "the line to the hub" will call it | `runner/thread/host.ts`, line 2 |
| The client knows three source kinds: `runner`, `hub` and `host`. The hub kind "sends nothing yet" | `chat/client/threads/sources.ts` |
| The fields that a summary lacks are optional "gap" fields: `seenSeq`, `latestEvent`, `stateSince`, `lastResult`, `lastCardAnswer`, `limit`, `pullRequests`, `uncommitted`, `toPush`, `snoozedUntil` | `chat/client/threads/gaps.ts` |
| The browser build reads host threads from `/api/threads/sidebar` and `/api/threads` and maps them to summaries. "The spec of the hub copy replaces this source with `/v1/threads` of the hub" | `chat/client/threads/host.ts` |
| The core keeps at most 5 thread streams for each source, because a browser opens 6 connections to one origin over HTTP/1.1 | `chat/client/threads/tails.ts` (`TAIL_CAP`) |

### 2.2 The host of today

| Fact | Where |
|---|---|
| The service runs `Bun.serve` with `idleTimeout: 60` and no WebSocket handler (`Bun.Server<undefined>`) | `platform/http/server.ts` |
| A host run keeps its events as one row each: `run_events (run_id, seq, type, event json, created_at)`, primary key `(run_id, seq)` | `platform/db/schema.ts` |
| An upload is a row in `attachments` with its `sha256`. The bytes are files in the data folder. The backup of the data folder holds them | `platform/db/attachments.ts`, `docs/host.md` |
| Web Push rows are keyed by their endpoint. The service signs with its VAPID keys (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`). A payload holds at most 3,993 bytes of plain text | `platform/db/push.ts`, `platform/config.ts`, `platform/notify/web-push.ts` (`maxPayloadBytes`) |
| The notifier pushes for host runs: an approval, a budget hold, a passed run, a failed run. It sends one push for each fact | `platform/notify/notifier.ts` |
| The pull requests of host runs live in `pull_request_states`, read again from GitHub when a state is old | `platform/db/pull-states.ts` |
| "A reverse proxy on the host can end TLS" for `PUBLIC_ORIGIN` | `docs/host.md`, "What the host must provide" |

### 2.3 The sign-in draft

| Fact | Where |
|---|---|
| A runner holds `agr_…` in `hub.json` and sends `Authorization: Bearer agr_…` "on the request that opens the line: an HTTP request, or the upgrade of a WebSocket" | Sign-in spec section 5.8 |
| A runner credential reaches only the line path and `DELETE /v1/runners/current` | Sign-in spec section 5.10 |
| The hub checks that the runner id of `hello` is the id of the credential (`runner_mismatch`). The runner checks the hub id in `welcome` (`hub_mismatch`) | Sign-in spec section 5.8 |
| A 401 on the line stops the tries. The runner reports `refused` | Sign-in spec section 5.8 |
| A removal closes each stream and the line of the credential within 1s | Sign-in spec section 5.10 |
| `push_subscriptions` gets `device_id`. The hub knows the device of each request by its credential | Sign-in spec sections 5.10 and 10 |
| The Mac app reaches the hub through its main process at `app://app/hub/`. A Node agent has no limit of 6 connections | Sign-in spec section 5.7 |

### 2.4 Libraries

Read through Context7 on 2026-12-21 (`/oven-sh/bun`, `docs/runtime/http/websockets.mdx`).

| Fact | Source |
|---|---|
| `Bun.serve` takes a `websocket` handler. `server.upgrade(request, { headers, data })` upgrades a request and attaches data | Bun docs |
| `idleTimeout` closes an idle WebSocket. Default 120s, range 0 to 960. "Bun pings the client shortly before the timeout, and the client's pong keeps an idle connection open" | Bun docs |
| `maxPayloadLength`: default 16 MB. Bun closes the connection with code 1009 above it | Bun docs |
| `backpressureLimit`: default 16 MB. `send` returns -1 under backpressure, 0 when dropped, else the bytes sent. `drain` runs after -1 | Bun docs |
| The client `new WebSocket(url, { headers })` sends custom headers on the upgrade, such as `Authorization`. It has `ping()`, `pong()` and `terminate()`, and `ping` and `pong` events. "This is a Bun-specific extension and does not work in browsers" | Bun docs |

### 2.5 Comparable products

The build 3 plan research opened these on 2026-12-21. This draft opened T3 Code and Happy again on 2026-12-21, because the pick of the line leans on them.

| Product | The line to its server | Source |
|---|---|---|
| T3 Code | "RPC sockets authenticate at upgrade." Reconnect: "jittered, capped exponential backoff that resets only after a connection stays up." A stalled request probes the session before it replaces the socket. The page does not say "WebSocket" | [09_connection-runtime.md](https://github.com/pingdotgg/t3code/blob/main/docs/internals/09_connection-runtime.md) |
| Happy | "Socket.IO server at path `/v1/updates` (transports: websocket, polling)", HTTP for reads and actions. The bearer token goes in the handshake. Each update has a per-user `seq` "used for sync ordering" | [protocol.md](https://github.com/slopus/happy/blob/main/docs/protocol.md) |
| OpenCode | An HTTP API with an event stream | [opencode.ai/docs/server](https://opencode.ai/docs/server/), plan research, not reopened |
| Claude Code Remote Control | Outbound HTTPS only. It polls for work | [Remote Control docs](https://code.claude.com/docs/en/remote-control), plan research, not reopened |
| Vibe Kanban, Omnara, Codex app | A relay or a tunnel. The protocol is not named | Plan research, not reopened |

The mailbox: the plan research found no product that queues a message on a server while the machine is off. T3 Code "never auto-replays mutations". The Codex app and Claude Code Remote Control stop until the machine is back. Not found for the line and the mailbox: Conductor, Zed, Emdash, Superset, Orca, Cursor.

## 3. Terms

The terms of the [protocol spec](../thread-protocol/spec.md) section 3 hold. This spec adds:

| Term | Meaning |
|---|---|
| The line | The one WebSocket that a runner opens to the hub (section 6.1.1 picks the transport) |
| A file | The bytes of an attachment, named by their SHA-256 |
| A device | A paired device of the sign-in spec: a browser, the Mac app, the phone. It has an id and a name |
| A watch | An app stream of one thread on the hub. The hub tells the runner when the first one opens and when the last one closes |

## 4. Rules

1. **The rules of the protocol hold.** One writer, the copy never leads, a reader can always continue, a sender can always retry (protocol section 4).
2. **One line for each runner.** A second line of the same runner closes the first.
3. **The copy never blocks a turn.** The runner writes its log first. The line sends later.
4. **The hub stores before it sends.** Each command goes to the mailbox first, in one transaction. Only then does the hub send it down the line.
5. **The owner sees each waiting command.** A command that waits shows its age in the thread and in the list, with "Take back".
6. **A removed runner writes nothing more.** Its copy stays readable until the owner deletes it.

## 5. Design

### 5.1 The parts

```text
 phone, browser ── HTTPS + SSE, cookie ──┐
 Mac app (main process) ── bearer ───────┤      hub (the agents service)
                                         ├──►  /v1 routes ─ copy ─ Postgres
 Mac runner ── WebSocket, runner bearer ─┘      line ─ mailbox ─ files ─ push
```

- **The line server**, in `platform/hub/line.ts`: the upgrade, the frames, the liveness, the map of open lines.
- **The copy store**, in `platform/db/copy.ts`: the tables of section 5.5, with Drizzle.
- **The copy routes**, in `platform/http/routes/threads.ts`: the paths of protocol section 5.11, served from the copy.
- **The mailbox store**, in `platform/db/mailbox.ts`: the rows, moved by `moveMailbox` of `chat/protocol/mailbox.ts`.
- **The push rule**, in `platform/notify/thread-push.ts`.
- **The line client**, in `runner/hub/`: the connect, the reconnect, the batches, the commands.
- **The hub source**, in `chat/client/threads/`: the `hub` kind that sends requests at last.

### 5.2 The line

`GET /v1/runner/line` with `Upgrade: websocket` and `Authorization: Bearer agr_…` (sign-in spec section 5.8).

- The hub checks the credential before the upgrade. A bad one gets a 401 and no upgrade.
- Each frame is one text message of JSON. No binary message. One message holds one frame of `chat/protocol/line.ts`.
- The hub sets `maxPayloadLength` to 4 MB. A batch is at most 1 MB, and a `state` or a `snapshot` fits in the rest. A larger message closes the line with 1009 (Bun). The protocol question of the entry size limit (its 7.4) can lower it.
- The runner sends `hello` first. The hub answers `welcome` or closes the line. Each other frame before `welcome` closes the line with 4400.
- The hub keeps the line of each runner in a map by runner id. A new line of the same runner closes the old one with 4409 (rule 2).
- The hub reads frames of one line in order, one at a time. Each frame that changes the store is one transaction.
- Under backpressure (`send` gives -1), the hub sends no more `command` frames until `drain`. `entries` frames need no such rule: the runner sends a batch only after a `want` or an `ack` (protocol section 5.7).

The close codes. RFC 6455 keeps 4000 to 4999 for an application:

| Code | Reason | The runner then |
|---|---|---|
| 4400 | `frame_invalid`: a frame fails its schema, or comes before `welcome` | Connects again with the backoff |
| 4401 | `signin_required`: the credential was removed while the line was open | Stops. Reports `refused` (sign-in spec) |
| 4403 | `runner_mismatch` (sign-in spec) | Stops. Reports `refused` |
| 4409 | `replaced`: a newer line of the same runner opened | Does not connect again from this line |
| 4426 | `version_runner`: the hub does not speak the version of the runner | Stops. Reports "Update the runner" |
| 1001 | The hub stops for a restart | Connects again with the backoff |

### 5.3 Liveness and reconnect

The known flaw of a long socket is a socket that died in a sleep and gives no close event (protocol question 7.1). A Mac sleeps. So each side checks the other.

- **The hub** sets `idleTimeout: 60` on the WebSocket. Bun pings before the timeout and closes a line that gives no pong (section 2.4).
- **The runner** sends a `ping` frame each 20s. When no frame came for 45s, it closes the socket with `terminate()` and connects again.
- **A wake.** The runner runs a timer each 5s. When the wall clock moved 15s more than the timer, the Mac slept. The runner then closes the line and connects at once, with no backoff. So a wake reconnects in about 5s, not 45s.
- **The backoff.** 1s, then double, at most 60s, with full jitter. It resets after a line stays open for 60s. This follows T3 Code (section 2.5).
- **What stops the tries**: 4401, 4403, 4426, and a 401 on the upgrade. The runner shows the reason in `GET /v1/hub` (sign-in spec section 5.8).
- **After each connect**, the runner sends `hello`, then `index`. The copy rules do the rest (protocol section 5.7). No other state carries across a drop.

No data gives the numbers 20s, 45s and 60s. They are constants in one file. The build adds a test with a fake clock for each one.

### 5.4 Versions on the line

Protocol section 5.10 gives one whole number as the version. Two sides of different ages meet on the line:

- `hello` gets an optional field `versions: { min, max }`. A runner with no field speaks only `version`.
- The hub picks the highest version that both speak, and names it in `welcome`. With none, it closes with 4426, and the runner says "Update the runner". A runner that gets a `welcome` with a version that it does not speak closes the line and says "Update the hub".
- The hub drops an old version only in a release whose notes say so. The Machines card of a runner shows "Update this Mac" while its runner speaks less than the highest version of the hub.
- A frame type that a side does not know: it logs it once and skips it (protocol rule 7).

### 5.5 The copy in Postgres

Section 6.1.2 holds the costly choice. The pick: one row for each entry, as `run_events` does for a host run.

| Table | Columns | Notes |
|---|---|---|
| `hub_runners` | `id` (the runner id), `name`, `version`, `opened_at`, `heard_at`, `machine` (json, the last `machine` frame), `removed_at` | One row for each runner that ever opened a line |
| `thread_copies` | `thread_id` (primary key), `runner_id`, `log_id`, `seq` (the last entry held), `summary` (json), `state` (json), `state_seq`, `gaps` (json, section 5.6), `change` (bigint), `gone_at` | `change` takes the next value of one sequence at each write. It is the cursor of the list stream |
| `thread_entries` | `thread_id`, `seq`, `at` (bigint, ms), `turn`, `type`, `event` (json) | Primary key `(thread_id, seq)`. An index on `(thread_id, type, seq)` finds the starts of turns for `tail` and `history` |
| `mailbox_commands` | `id` (the command id, primary key), `thread_id`, `runner_id`, `command` (json), `state`, `reason` (json), `at`, `sent_at`, `device_id`, `position` (bigserial) | `position` keeps the order in which commands came |
| `thread_seen` | `thread_id` (primary key), `seq` | The seen mark of the hub. Only grows |
| `hub_files` | `sha256` (primary key), `bytes`, `media_type`, `name`, `created_at` | The bytes are files in the data folder, `hub-files/<sha256>` |

- The columns use `json`, as `run_events` does, so the hub stores the text that the runner sent.
- A `reset` of a log (a new log id, or an entry that differs) deletes the rows of that thread and takes the log from 1 (protocol section 5.7). It is one transaction.
- `gone` sets `gone_at`, deletes the entries and keeps the copy row 30 days, so a list cursor can still give `thread.gone`. A cursor older than the oldest tombstone gets `reset`.
- Each query uses Drizzle, in `platform/db/` (AGENTS.md).
- The copy has no prune. It keeps each thread while its runner keeps it. The build measures the size of 100 recorded turns and reports it.

### 5.6 How the copy follows a log

The hub runs `followIndex`, `followEntries` and `nextBatch` of `chat/protocol/copy.ts`, as the contract test does. This spec adds what the pure rules leave open:

- **The write.** An `entries` frame is one transaction: insert the entries, set `seq`, set the gap fields, bump `change`. Then the hub sends `ack`.
- **The gap fields.** At each write, the hub works out from the new entries the fields of `chat/client/threads/gaps.ts` that a log gives: `latestEvent`, `stateSince`, `lastResult`, `lastCardAnswer`, `limit`. It uses the pure functions of `chat/client` that the screens use now. `seenSeq` comes from `thread_seen`. So the phone list shows the same parts as the Mac list.
- **The state.** A `state` frame replaces `state` and `state_seq`. A `state` with a `seq` that is lower than the one held is old, and the hub drops it.
- **The live frames.** The hub sends `watch` with `watched: true` when the first app stream of the thread opens on the hub, and `false` when the last one closes. Deltas and snapshots then pass from the line to the open streams. The hub stores none.
- **A thread that a runner does not own.** The hub refuses its entries (protocol section 5.7) and logs it once.

### 5.7 The routes on the hub

The hub serves the paths of protocol section 5.11 from the copy, with a device credential (sign-in spec):

- `GET /v1/threads`: the summaries of `thread_copies` with no `gone_at`, newest `lastAt` first, 200 on a page. Each summary gets `owner` (with the runner name, section 5.13), `mailboxWaiting` and the gap fields.
- `GET /v1/threads/events`: the changes after a `change` cursor, then `live`. A write wakes the streams through an in-process bus.
- `GET /v1/threads/:thread/events`: the entries after the cursor from `thread_entries`, then each new entry, `state` and delta as it comes. `tail=<n>` and `GET …/history` read the index of the turn starts.
- `PUT /v1/threads/:thread/seen`: the larger value wins.
- `GET /v1/runners`: the runners for Machines (section 5.12).
- `DELETE /v1/runners/:id/copy`: deletes the copy of a removed runner (section 5.9).

The browser build and the phone read the hub at the same origin with the cookie. The Mac app reads it through `app://app/hub/` (sign-in spec section 5.7).

### 5.8 Commands and the mailbox

A command reaches the hub with `POST /v1/threads/:thread/commands`.

1. The hub checks the credential, the schema, and that the runner of the thread is known and not removed.
2. It stores the command in `mailbox_commands` as `waiting`, with the id of the device that sent it (rule 4).
3. When the line of the runner is open, the hub sends it and waits up to 5s for the receipt. A receipt in time is the answer. Else the answer is `{ command, state: "waiting" }`, and the receipt settles the row later.
4. When the line opens, the hub sends each waiting command of the runner in `position` order, after `welcome` and before `index`.
5. A `drop` of the line puts each `sent` command with no receipt back to `waiting` (`moveMailbox`). The runner answers a repeat with its first receipt (protocol rule 6).

The answer in step 3 gives the common case one round trip: the phone shows "Taken by the Mac" at once when the Mac is awake. The 5s has no data behind it.

**Expiry.** Section 6.1.3 holds the costly choice. The pick: no expiry, as protocol question 7.2 recommends. A command that names a state expires by itself already: the runner refuses an `approval.answer`, a `question.answer` or a `turn.cancel` whose card closed or whose turn ended (protocol section 5.5).

**How the owner sees a waiting command.**

- In the thread, on the device that sent it: the delivery line of the thread screens spec section 5.10, with "Take back". It adds the age: "Waiting for Studio Mac · 3h".
- In the thread, on each other device: the `mailbox` field of the state lists each waiting command (protocol section 5.3). The screen shows the message as pending, with "From your phone" and "Take back".
- In the list: a row with `mailboxWaiting` above 0 shows "1 waiting" next to its state.
- In Machines: the card of a runner whose line is closed shows "2 messages wait", and a link to each thread.

**Take back.** `DELETE /v1/threads/:thread/mailbox/:command`, from any signed-in device, not only the sender. One owner holds each device. The hub refuses a command that it sent (`mailbox_sent`).

**The device of a message.** Section 6.1.4 holds the costly choice. The pick: the hub writes `from` on each command that it takes, and the runner keeps it on the `user.message` that the command writes.

### 5.9 A removed runner

The sign-in spec removes the credential and closes the line. This spec adds:

- The hub sets `removed_at` on the row of the runner.
- Each `waiting` and `sent` command of the runner moves to `refused` with the code `runner_removed`. The thread shows "The Mac was removed from the hub" in place of the delivery line.
- A new command to a thread of the runner gets 409 with `runner_removed`.
- The copy stays readable, with a mark "Removed" on its rows. The Machines card of the runner has "Delete its threads from the hub", which calls `DELETE /v1/runners/:id/copy`. The confirm says how many threads it deletes.
- The same runner can pair again (sign-in spec). A new line clears `removed_at`, and the copy goes on from its `seq`.

### 5.10 Files

Section 6.1.5 holds the costly choice. The pick: the runner sends each file that an entry of a copied thread names, in the background.

- `PUT /v1/runner/files/:sha256` with the runner credential and the bytes. The hub checks the hash and the size, writes `hub-files/<sha256>`, then the row. The same hash again answers 200 with no write.
- `GET /v1/runner/files/:sha256` with the runner credential gives the bytes of a file that a device uploaded to the hub. The runner reads them before it accepts the command that names the file (protocol section 5.6).
- These are the two new paths that a runner credential reaches. The sign-in spec lists the line path and `DELETE /v1/runners/current` today. This spec adds these two.
- The runner sends a file after the batch that names it is acked, and before it sends more files of later batches. A file never blocks a batch (rule 3).
- The limits are the limits of the runner store: an image up to 10 MiB, another file up to 50 MiB (the build 3 plan, decision 5, from T3 Code).
- `GET /v1/attachments/:id` on the hub serves the bytes to a device. A file that has not come yet answers 404 with `file_pending`. The screen shows "On the Mac. Not copied yet."
- A daily sweep deletes each file that no entry and no waiting command names.

### 5.11 Push

The hub pushes for runner threads with the Web Push of today. The push of host runs stays as it is.

**When.** The hub checks each write of the copy:

| What changed | Push text | Setting |
|---|---|---|
| `needsYou` became true: an approval | Title, then "Wants to <tool summary>" | "Push to the phone" |
| `needsYou` became true: a question | Title, then "Asks a question" | "Push to the phone" |
| The state became `failed` | Title, then "Failed" | "Push to the phone" |
| A turn ended with `result` and no card waits | Title, then "Done" | "Push when a thread ends" |
| A waiting command was refused | Title, then "The Mac refused your message" | "Push to the phone" |

- One push for each fact: the key is the thread id and the `seq` of the entry that made it.
- The hub sends no push while an app streams that thread on the hub. The owner is looking at it.
- The URL opens the thread: `/threads/:thread`.
- The settings are the two switches of today (desktop shell spec section 5.14, Notifications).
- The push of a new pairing stays with the sign-in spec.

**The Mac.** The Mac app shows its own alerts from the list stream while it runs (desktop shell spec section 5.18). With a hub, that list holds the copies of the other runners too, so the Mac alerts for a thread of another Mac. With the app quit, the Mac gets no alert, unless the owner turned on push in the web app in Safari on the Mac, which is one more Web Push device. A native push to the Mac app needs a signed app. It waits for the final name (decision 0014, item 7). Whether Safari on macOS takes Web Push from an installed web app was not checked in this draft.

### 5.12 What the phone and Machines read

| Part | Source on the hub |
|---|---|
| The phone home list, its groups and its cards | `GET /v1/threads` and its stream, with the gap fields of section 5.6. Tail streams as on the Mac (desktop shell spec section 5.10) |
| The phone thread screen | `GET /v1/threads/:thread/events?tail=1`, then `history` pages |
| "Waiting for the Mac", "Taken by the Mac", "Take back" | `mailbox` in the state, and the answer of the command |
| "From your phone" | `from` on `user.message` (section 6.1.4) |
| "The Mac" as a name | `owner.name` (section 5.13) |
| Machines: each runner, its version, line open, last heard | `GET /v1/runners` |
| Machines: live turns, CPU, memory, disk of a Mac | The last `machine` frame of the runner (section 5.13) |
| Machines: "2 messages wait" | The count of `waiting` rows of the runner |
| The usage line and Usage | The host API, as today |

`GET /v1/runners` gives each runner: `id`, `name`, `version`, `open`, `heardAt`, `removed`, `threads` (the count of copies), `waiting`, and `machine` or null.

### 5.13 What this spec asks of the protocol spec

The wire is frozen (decision 0014, item 5). Each item below is an optional field or a new frame, so it fits protocol rule 7. The protocol spec takes them in one change, after the owner's picks:

1. `hello.versions: { min, max }` (section 5.4).
2. `owner.name` on the state and the summary of the hub (section 5.12).
3. A `machine` frame, runner to hub, each 60s: `{ turns, cpu, memory: { used, total }, disk: { free } }`. The hub keeps the last one.
4. `from` on a command and on `user.message`, if the owner picks it (section 6.1.4).
5. The close codes of section 5.2, and the codes `runner_removed` and `file_pending`.

### 5.14 The host threads and their pull requests

Until the host runner moves to rule 1 (decision 0014, item 4), the host has its own run chains. The browser build reads them through the host-thread source (section 2.1).

- `GET /v1/threads` of the hub also lists the host threads, as summaries with `runner: "host"`. The map of `chat/client/threads/host.ts` moves to the service, so each app reads one list.
- A host summary carries `pullRequests` from `pull_request_states` and `snoozedUntil`, as the host API gives them today.
- A host thread opens in the run page of today. Its stream stays on the host paths until the host runner spec.
- The browser build then drops the host-thread source and reads the hub source only (desktop shell spec section 5.4).

The pull requests of a runner thread come from the tools for threads spec. The hub passes on a summary field that the runner sends.

## 6. Decisions

### 6.1 Open: the owner picks

The rally page shows each one with a visual.

**6.1.1 The transport of the line.** Each runner and each hub in use must speak it. Open: the owner picks.

| Option | Who does this | The data |
|---|---|---|
| **One WebSocket that the runner opens, with JSON frames both ways** (pick) | [Happy](https://github.com/slopus/happy/blob/main/docs/protocol.md) (Socket.IO, websocket first). [T3 Code](https://github.com/pingdotgg/t3code/blob/main/docs/internals/09_connection-runtime.md) (sockets that "authenticate at upgrade", the word WebSocket is not on the page: unverified) | One connection carries the deltas of a turn up and the commands down. Bun has the server and the client, and the client sets `Authorization` on the upgrade (section 2.4). Bun pings for the hub. The cost: the reverse proxy of the host must pass the upgrade, and a dead socket after a sleep needs the checks of section 5.3 |
| HTTPS from the runner: a POST for each batch, and an SSE stream down for commands | [OpenCode](https://opencode.ai/docs/server/) (HTTP plus an event stream), plan research, not reopened | Passes each proxy. But the deltas of a watched thread are many small frames each second: each one is a POST, or one long POST body |
| HTTPS that polls for work | [Claude Code Remote Control](https://code.claude.com/docs/en/remote-control), plan research, not reopened | The simplest. But a command waits up to one poll, and deltas do not fit |

No majority: 2 sockets, 1 stream, 1 poll, 3 relays that do not name their protocol. The pick follows the two products that sync a log of their own to a server, which is this design. The rules of the copy pass over each transport (protocol issue 05), so a later change moves only the transport code.

**6.1.2 The form of the copy in Postgres.** Each copied thread is stored in it, and a change later moves each row. Open: the owner picks.

| Option | Who does this | The data |
|---|---|---|
| **One row for each entry, `(thread_id, seq)`, the event as `json`** (pick) | The host of today: `run_events` has the same shape for each run (section 2.2). The runner keeps one row for each entry in SQLite (runner spec section 5.2). Happy and T3 Code: not checked | `tail`, `history` and the cursor read a range of an index. The backup of the database covers it. One write for each batch |
| One JSON lines file for each thread in the data folder, with only the summary in Postgres | No product found | Fast appends. But a reset rewrites a file, `tail` needs an index of its own, and two stores must stay in step |
| The copy in `run_events`, with a thread as a run | No product found | One table less. But a host run and a copy follow different rules: a copy can be dropped and taken again from 1 |

**6.1.3 Does a waiting command expire?** The plan research found no product that queues a phone message on a server while the machine is off. The mailbox is the owner's decision 0007, so it stays. Open: the owner picks.

| Option | Who does this | The data |
|---|---|---|
| **No expiry. Each waiting command shows its age and "Take back"** (pick) | No product queues (section 2.5). Protocol question 7.2 recommends it | A command that names a card or a turn expires by itself (section 5.8). Only `message.send`, `thread.create` and `thread.update` can wait long. The risk: a message that waits 3d starts work with no warning |
| An expiry after 24h: the hub refuses the command with `mailbox_expired` and pushes | No product found | No old message starts work. But the owner must send it again, and 24h has no data |
| No mailbox: a command to a closed line gets "The Mac is offline" | T3 Code, the Codex app and Claude Code Remote Control stop until the machine is back (plan research) | What most products do. But decision 0007 picked the mailbox, so this needs a change of that decision |

**6.1.4 The device of a message.** A `user.message` is a log entry, and an entry never changes. Open: the owner picks.

| Option | Who does this | The data |
|---|---|---|
| **The hub writes `from: { device, name, client }` on each command that it takes. The runner keeps it on the `user.message`. A command on the socket of the runner has no `from`: it came from the Mac** (pick) | No product found | Each device shows "From your phone", the Mac too. The cost: one optional field on a command and on an event |
| The hub keeps the device id on its mailbox row only | No product found | No wire change. But the Mac app reads its runner, not the hub, so the Mac cannot say "From your phone" |
| No device | No product found | The thread screens line "From your phone" never shows |

**6.1.5 Which bytes of a file go to the hub.** The protocol leaves it to this spec (its section 5.9). Open: the owner picks.

| Option | Who does this | The data |
|---|---|---|
| **Each file that an entry names, sent in the background after its batch, by its hash** (pick) | T3 Code keeps files on the machine that runs the agent (plan research). No product found that copies them | The phone shows an image while the Mac sleeps, which is the point of the copy (decision 0007, item 7). The cost: hub disk, at most 10 MiB for an image and 50 MiB for another file |
| On demand: the hub asks the runner for a file when a device opens it | No product found | No disk on the hub. But the image is missing exactly while the Mac sleeps |
| Images only, the other files on demand | No product found | Most of the screen value for less disk. Two paths to keep |

### 6.2 Taken in this draft

Reversible. Each one has its reason.

1. **The hub answers a command with its receipt when it comes within 5s** (section 5.8). One round trip in the common case. `commandAnswerSchema` takes both forms already.
2. **The runner pings each 20s, the hub closes after 60s idle, and a wake reconnects at once** (section 5.3). The checks catch a socket that died in a sleep. No data gives the numbers.
3. **The backoff is jittered, capped at 60s, and resets after 60s up**, as T3 Code (section 2.5).
4. **The hub picks the highest version that both sides speak** (section 5.4). An old runner keeps working on a new hub until a release drops its version.
5. **Any signed-in device can take back a waiting command** (section 5.8). One owner holds each device.
6. **The hub works out the gap fields from the copy** (section 5.6). The phone list then shows the same parts as the Mac list, with the pure functions that exist.
7. **No push while an app streams the thread** (section 5.11). The owner is looking at it.
8. **A removed runner keeps its copy until the owner deletes it** (section 5.9). No data is lost by a removal alone.
9. **The hub lists the host threads in `/v1/threads`** (section 5.14). One list for each app, and the browser build loses its second source.
10. **The copy has no prune** (section 5.5). The build measures its size first.

## 7. Questions

Each one has a recommendation. None changes what gets built first.

1. **A notice when the Mac takes a command that waited long.** Recommendation: a push "Your message reached the Mac after 3h" when it waited over 1h. No data.
2. **Push to the phone while the Mac app is in front.** No product data was checked. Recommendation: not in the first build. The skip of section 5.11 covers an open thread.
3. **A list of all waiting commands in one screen.** Recommendation: no. The rows and the Machines card show them.
4. **Compression on the line.** Recommendation: off. The build measures the bytes of a replay of 5,000 entries first.

## 8. Waves

No time is given: no measured base exists for one. The issue files come after the owner's picks. The waves below assume the picks of section 6.1.

| Wave | What it builds |
|---|---|
| 1 | The tables of section 5.5, the copy store and the line server with a fake runner. The contract test of the protocol runs against the real store |
| 2 | The line client of the runner: connect, `hello`, `index`, batches, liveness, wake and backoff |
| 3 | The routes of section 5.7 from the copy, and the hub source in `chat/client/threads/` |
| 4 | The mailbox through the line, the 5s receipt, take back, a removed runner |
| 5 | Files, push, `GET /v1/runners` and the Machines cards |
| 6 | The host threads in `/v1/threads`, and the browser build on the hub source only |

The protocol change of section 5.13 lands before wave 2.

## 9. Done when

1. A test runs a real runner line against a real hub with Postgres. It copies a log of three turns, drops the line in the middle, restarts the hub, and the copy equals the log.
2. A test sleeps the clock of the runner by 10m. The runner reconnects within 6s of the wake, and no command repeats.
3. A command sent while the line is closed waits, shows in `mailbox`, and reaches the runner once when the line opens. A command taken back never reaches it.
4. A runner of version 1 works on a hub that speaks 1 and 2. A runner that speaks only 3 gets 4426.
5. The phone list reads the hub and shows the gap fields of a Mac thread. A new entry reaches an open stream within 2s.
6. A push goes out when a copied thread needs the owner, and none while an app streams it.
7. A removal of a runner refuses its waiting commands and keeps its copy readable.
8. `bun preflight` passes, and `bun run test:desktop` passes.

## 10. Out of scope

- The credentials, the pairing, the access list and the proof on each request: the sign-in spec.
- The host runner under the rule of one writer: a spec of its own (decision 0014, item 4). Its threads stay host threads here (section 5.14).
- A move of a thread to another runner, and a restore of a log from its copy.
- The pull requests of a runner thread, and their checks: the tools for threads spec.
- A native push to the Mac app, which needs a signed app: after the final name (decision 0014, item 7).
- The Expo phone app: the later spec of the phone app. It reads the same routes.
- "Pause new runs" on a machine: the runner spec, through the protocol spec.
- The size limit of an entry: protocol question 7.4.
- A relay or access from outside the private network: decision 0013, item 6.
