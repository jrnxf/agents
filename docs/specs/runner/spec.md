# Spec: the runner on the Mac

Status: a draft. The owner's review of it is open. Section 6 holds the decisions that are made. Section 7 holds the questions that are open. The parts that hold under every open option are built from the issue files in `issues/`. Each issue file names its pull request when it lands.
Date: 2026-12-20.

This is the second of eight specs for threads that a person drives (decision [0014](../../decisions/0014-thread-system-plan.md), decision 1). It builds on [the thread protocol](../thread-protocol/spec.md). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Decision [0007](../../decisions/0007-the-runner-owns-its-threads.md) says that the runner owns the log of its threads. This spec makes the runner exact: the program on the Mac that keeps the log of each thread on disk, runs one queue for each thread, drives the agent through a driver, serves the app on the same Mac with the thread protocol, and opens one line to the hub.

The build of this spec adds the folder `runner/`. It changes `chat/protocol` only through the protocol spec (decision 0014, decision 5). It adds no hub route. The hub side of the line is the spec of the hub copy.

The spec is a success when all of these are true:

1. A thread on the Mac runs a Claude turn from a `message.send`, and its log is on disk.
2. A kill of the runner in the middle of a turn loses no entry that the runner wrote, and no receipt.
3. After the kill, the restart rule decides for each thread: the turn goes on by itself, or the thread waits for the owner.
4. A reader of the log on disk gets the same entries as a reader of the stream, from any cursor.

## 2. Facts

| Fact | Where |
|---|---|
| The queue of one thread exists, with no I/O. It takes `message.send`, `queue.remove` and `turn.cancel`, and talks to the agent through a `Driver` with `start`, `steer` and `stop`. The runner calls `ended` when a turn ends | `runner/queue/types.ts`, `runner/queue/queue.ts` (PR 429) |
| The rule of one effect, the refusals that depend on a state, and the fall-back of `steer` and `interrupt` to `auto` are pure functions | `chat/protocol/commands.ts` (`decide`, `refuseForState`, `sendHow`) |
| The entry, the log, the cursor and the state of a thread have zod schemas | `chat/protocol/thread.ts` |
| The frames of the line of the runner and the rules of the copy are pure functions, with a batch limit of 500 entries and 1 MB | `chat/protocol/line.ts`, `chat/protocol/copy.ts` |
| The host drives Claude with one `query()` of the Agent SDK in streaming input mode. The prompt is an input queue that stays open, so a steer reaches the live turn as a user message with priority `next` | `platform/runtime/sdk-runner.ts` |
| The host maps the messages of the SDK to the events of the protocol with a pure mapper | `platform/runtime/map-events.ts` |
| A resume of the SDK takes a session id. The effort does not stay in a session, so the host sends it on each query | `platform/runtime/sdk-runner.ts`, `platform/runtime/options.ts` |
| The host interrupts a turn with `Query.interrupt()`. A cut turn ends with a result whose terminal reason is `aborted_tools` or `aborted_streaming` | `platform/runtime/sdk-runner.ts`, `platform/runtime/send-now.ts` |
| One contract file proves a rule for two adapters of one interface | `platform/runtime/runner-contract.ts` |
| The repository pins `@anthropic-ai/claude-agent-sdk` 0.3.332 and needs Bun 1.4.5 or later. `bun:sqlite` comes with Bun | `package.json` |
| On an Apple silicon Mac with Bun 1.4.3, 5,000 appends of a 500-byte entry took 92 ms to 205 ms to a JSON lines file with an `fsync` after each, and 254 ms to SQLite in WAL mode with `synchronous=FULL`, one transaction for each entry. A read of the 100 entries after a cursor took 1.5 ms from the file (a parse of the whole file) and 0.2 ms from SQLite. Each number is under 0.06 ms for one append | A measurement for this draft on 2026-12-20, two runs. The script is not in the repository |
| A new Claude Code session starts in the `auto` permission mode since v2.1.283 | code.claude.com/docs/en/permission-modes, read on 2026-12-20 |
| Codex CLI in a git folder starts with writes limited to the workspace and `on-request` approvals: "Defaults include no network access and write permissions limited to the active workspace" | developers.openai.com/codex/agent-approvals-security, read on 2026-12-20 |
| Gemini CLI asks before a tool call by default (`general.defaultApprovalMode` is `"default"`). Cursor asks before a terminal command. T3 Code starts with full access | Their public docs and repositories, read on 2026-12-20 |
| T3 Code holds an idle-sleep assertion with `caffeinate -i -w` while a turn runs. Codex holds `PreventUserIdleSystemSleep` behind `features.prevent_idle_sleep`, off by default. Conductor keeps the Mac awake when it is on power | Their public repositories and docs, read on 2026-12-20 |
| After a crash, T3 Code resumes a cut turn by itself, on by default. After 3 crash recoveries in a row, the thread waits. Claude Code background sessions wait for a reply. The Claude SDK has an opt-in `CLAUDE_CODE_RESUME_INTERRUPTED_TURN` | Their public repositories and docs, read on 2026-12-20 |
| Claude Code's `claude agents` runs its sessions under a supervisor process of its own. The Claude desktop app interrupts a local turn when it quits. T3 Code runs its server as a child of the app, with an optional launchd service that starts at login | Their public docs and repositories, read on 2026-12-20 |

## 3. Terms

The terms of [the protocol spec](../thread-protocol/spec.md) (section 3) hold. This spec adds:

| Term | Meaning |
|---|---|
| Driver | The part that runs a turn with one provider. The Claude driver is the first. The drivers spec adds Codex and ACP |
| Thread host | The part of the runner that holds one thread: its queue, its log, its driver and its state |
| Store | The file on disk that holds the logs, the receipts, the queues and the driver data of all threads of one runner |
| Cut turn | A turn that has a `run.start` in the log and no `result`, because the runner stopped |
| Crash recovery | A start of the runner that finds a cut turn and resumes it |
| Keep-awake | The part that holds an idle-sleep assertion of macOS while a turn runs |

## 4. Rules

1. **The store comes first.** An entry, a receipt and a change of the queue reach the store before any reader or the hub sees them. A receipt goes back to the sender only after the store holds it.
2. **One command is one write.** The entries, the receipt and the queue change that one command makes go to the store in one transaction. After a crash, the store holds all of them or none.
3. **The queue owns the order.** The thread host does one call of the queue at a time. The append of the store gives each entry its `seq`, and only the queue calls it.
4. **A driver only reports.** A driver writes nothing to the store itself. It gives its events to the thread host, and the thread host appends them.
5. **No rules of our own.** The runner adds no permission rule to a provider. A thread runs in the mode that the provider gives it, or the mode that the owner set.
6. **A restart is a decision.** At start, the runner reads each thread with a cut turn and runs the restart rule. No turn starts before that rule has decided.
7. **A turn never waits for the hub.** The line to the hub runs in the background, as protocol section 5.7 says.

## 5. Design

### 5.1 The parts

```text
app on the same Mac ──HTTP + SSE──▶ ┌───────────── runner ─────────────┐
                                   │  thread host (one for each thread)│
hub ◀────── one line ──────────────│   queue ─ driver ─ store         │
                                   │  restart rule · keep-awake        │
                                   └───────────────────────────────────┘
```

- **The store**: one SQLite file through `bun:sqlite` (section 5.2).
- **The queue**: `runner/queue/`, one for each thread.
- **The driver**: one for each thread, made by the provider that the thread names (section 5.3).
- **The thread host**: it ties the three together and routes the commands that the queue does not do (section 5.4).
- **The restart rule**: a pure function that runs at start (section 5.5).
- **The keep-awake**: one for the runner (section 5.6).
- **The line to the app**: the paths of protocol section 5.11, served on the same Mac (section 5.7).
- **The line to the hub**: the frames and rules of protocol section 5.7. The hub side is the spec of the hub copy.

### 5.2 The store

The store is one SQLite database for each runner, in WAL mode with `synchronous=FULL`. It lives in the data folder of the runner: `~/Library/Application Support/agents/runner/store.db` on macOS. The name "agents" stays until the final name (decision 0014, decision 7). An environment variable can set another folder, for tests.

Its tables:

| Table | What it holds | Key |
|---|---|---|
| `threads` | The id, the log id, the provider, the place, the last `seq`, the archived mark, the count of crash recoveries in a row | The thread id |
| `entries` | Each entry of each log, as its JSON text, with its turn id | The thread id and the `seq` |
| `receipts` | Each command and its receipt, for the life of the thread (protocol rule 6) | The thread id and the command id |
| `queued` | The messages that wait for their turn, in order | The thread id and the place in the order |
| `driver` | What the driver needs to resume a thread, such as the Claude session id. Its shape belongs to each driver | The thread id |

- A torn write cannot happen in SQLite: a transaction that did not commit before a crash is gone after it (rule 2). So the runner needs no repair of a last line.
- A read after a cursor is one query on the key. A cursor with another log id gets a `reset`, as protocol section 5.1 says.
- `thread.delete` removes the rows of the thread in one transaction.
- The host of today uses Postgres. The runner on the Mac has no Postgres, so the store does not use the `platform/db` layer. It writes its queries with Drizzle and its `bun-sqlite` driver (`drizzle-orm` 0.45.4 has it), as the rule of the repository for queries says.

Why SQLite, not a JSON lines file for each thread: the speed does not decide it (section 2). Each append is under 0.06 ms in both. Rule 2 decides it. One command writes several entries, a receipt and a change of the queue. SQLite writes them in one transaction. A file needs a mark for the end of each group and a repair of a torn group at start, and the receipts would need a scan of the whole file or a second file. Section 6, item 5 keeps this pick.

### 5.3 The driver

The interface of `runner/queue/types.ts` stays: `start(turn, message)`, `steer(turn, message)` and `stop(turn)`. Each call resolves when the driver took the request. The spec adds what a driver gives back, through a sink that the thread host gives it when it makes the driver:

- `event(turn, event)`: a stored event of the turn, which the thread host appends.
- `live(turn, delta)`: a delta, which never reaches the store.
- `ended(turn, outcome)`: the end of the turn. The thread host appends the `result` and calls `ended` of the queue.
- `approval(turn, request)`: a question about a tool call. The thread host appends `approval.request` and waits for `approval.answer`.
- `saved(data)`: the data that the driver needs to resume the thread later. The thread host keeps it in the `driver` table.

A driver also says what it can do:

- `modes`: the permission modes of its provider, with the default mode of the provider.
- `resume(thread, data, note)`: start a turn on the saved session of a thread, with a note to the agent. The restart rule uses it.

**The Claude driver** runs the Agent SDK:

- One `query()` in streaming input mode for each live turn, as the host does. `steer` pushes a user message with priority `next`. `stop` calls `Query.interrupt()`.
- It reuses the event mapper of the host (`platform/runtime/map-events.ts`). The builder may move the mapper to a shared folder when an import rule needs that.
- It gives the session id to the thread host through the sink (`saved(data)`), and the thread host keeps it in the `driver` table (rule 4). A later turn resumes that session.
- It passes the permission mode of the thread when the owner set one. Else it passes no mode, and Claude decides (rule 5, section 6 item 1).
- It loads the settings of the owner (`settingSources` with `user`, `project` and `local`). So a thread acts as Claude Code does in the same folder on the same Mac.
- It sends the effort on each query (section 2).
- Its tests use the recordings of `tests/fixtures/sdk` through a fake SDK, as the host tests do. One contract file proves the rules of the `Driver` for the fake driver and for the Claude driver.

**What stays with the drivers spec**: the Codex and the ACP drivers, the map from their output to the events, a question from the agent to the owner (protocol question 7.6), the limits of a subscription, and the list of models of each provider.

### 5.4 The thread host

One thread host holds one thread. It is code with no socket: the line to the app and the line to the hub call it.

- At `thread.create`, it writes the thread row and `thread.start`, makes the driver of the provider, and sends the first message.
- It sends `message.send`, `queue.remove` and `turn.cancel` to the queue. It writes the entries and the receipt that the queue gives back in one transaction (rule 2).
- It does the other commands itself: `approval.answer` goes to the driver, `option.set` and `thread.update` write `thread.update`, `turn.retry` starts the last message again, and `thread.delete` stops the driver and removes the thread.
- Each command passes `decide` of the protocol first. A known id gets its first receipt from the `receipts` table, with no second effect.
- After each change, it gives the whole state of the thread to its readers (protocol section 5.3).
- At start, it rebuilds the queue of a thread from the `queued` table and the kept receipts from the `receipts` table.

The queue of today keeps its state and its receipts in memory. The thread host needs to make a queue from a saved state. That is a small change of `runner/queue/`, in issue 06.

### 5.5 The restart rule

At start, the runner reads each thread. A thread whose log has a cut turn goes through the restart rule, a pure function. Its input for each thread: whether its last turn is cut, whether the owner cancelled that turn, whether an approval waits for an answer, and the count of crash recoveries in a row. Its output: `resume`, or `wait`.

| Case | Output |
|---|---|
| No cut turn | Nothing to do |
| The owner cancelled the turn | `wait` |
| An approval waits for an answer | `wait`. The approval stays open |
| 3 crash recoveries in a row before this one | `wait` |
| Any other cut turn | `resume` |

- For `resume`, the runner ends the cut turn with its `result` (a cut by a restart), adds 1 to the count, and calls `resume` of the driver with the note "Your last turn was cut by a restart of the runner. Go on from where you stopped."
- For `wait`, the runner ends the cut turn with its `result` and writes a `note` that says why the thread waits. The thread waits for the next command of the owner.
- A turn that ends with its own `result` sets the count to 0.
- The queued messages of a thread stay in the queue. They start after the resumed turn, as at the end of any turn.

Section 6, item 4 holds the pick.

### 5.6 The keep-awake

The runner holds one idle-sleep assertion of macOS while any turn runs and the Mac is on power. It lets the assertion go when the last turn ends or when the Mac goes on battery. A closed lid still sleeps: an idle-sleep assertion does not stop the sleep of a closed lid.

- The decision is a pure function: the number of turns that run, the power source, and the setting. Its output: hold, or let go.
- The holder runs `caffeinate -i -w <pid of the runner>`, as T3 Code does. So the assertion ends with the runner, also after a crash. The builder may use the IOKit call through `bun:ffi` in its place, if the issue file finds a reason.
- The setting is on, on power only. The owner can turn it off, or turn on "also on battery".

Section 6, item 3 holds the pick.

### 5.7 The line to the app on the same Mac

The runner serves the paths of protocol section 5.11 for a runner: `GET /v1/threads/:thread/events` (SSE) and `POST /v1/threads/:thread/commands`, with the rest of that table. The same client code reads the runner and the hub.

How the app reaches the runner, and how the runner knows that the app is the owner, is open (question 7.2). It is a security boundary: a person who can send a command to the runner can run code on the Mac.

### 5.8 The line to the hub

The runner opens the line of protocol section 5.7 to the hub that it paired with. It answers `want` with entries from the store, sends `state` at each change, and takes `command` frames into the thread host, which orders them with the commands of the app (protocol rule 2). The pairing is the sign-in spec. The hub side is the spec of the hub copy. A runner with no hub works alone (decision 0007, item 7).

## 6. Decisions

### The runner is plain TypeScript

In the review of the list of specs on 2026-12-19, the owner picked "a trial first" for Effect: the first task of the runner build writes the queue of a thread two times, plain and with Effect, against the same tests. On 2026-12-20 the owner picked plain TypeScript from the result (decision [0015](../../decisions/0015-the-runner-is-plain-typescript.md)). The wire stays plain (decision 0011).

### A cancel and the queue

An accepted `turn.cancel` stops the turn that it names, and only that turn. The next queued message then starts the next turn, as at the normal end of a turn. A message that the owner does not want any more leaves the queue with `queue.remove`.

The owner's rule for a choice of product behavior is to do what most comparable products do. The behavior of the run page of today is not a reason, because the run page is replaced. Three products were read on 2026-12-20:

| Product | After a cancel, a queued message | Source |
|---|---|---|
| Claude Code (CLI) | Starts the next turn | Its public changelog: "Fixed a queued message being sent without the interrupted tool's result when pressing Esc while a tool was running", and "Fixed Remote Control stop/interrupt from claude.ai not fully canceling the CLI session the same way local Esc does, causing queued messages to never advance after interrupting a stuck tool or prompt" |
| Gemini CLI | Starts the next turn | Its public repository, `main` on 2026-12-20: Esc calls `cancelOngoingRequest(false)`, which keeps the queue (`AppContainer.tsx`, "user is in control"), and `useMessageQueue.ts` sends the queue when the stream is idle |
| Codex CLI | Goes back to the input box as an editable draft | Its public repository, `main` on 2026-12-20, `codex-rs/tui/src/chatwidget/input_restore.rs`: "restore them into the composer separated by newlines rather than auto-submitting the next one" |

Two of the three start the next queued message, so the runner does that. Codex is the exception. Two notes from the same changelog: in Claude Code a person can pull a queued message back into the box before the turn ends ("Use Up arrow to pull queued messages back for editing"), and its cloud sessions cancel a queued message on Stop ("Fixed pressing Stop while a self-hosted runner was still starting not cancelling the queued message"). A cancel in Cursor was not documented in a source that could be read.

The run page of today does the other thing: its `stop()` takes the queue back and ends the run (`docs/specs/interactive-session.md`). It moves to this rule when the host runner moves to the thread protocol (decision 0014, decision 4).

### The other decisions

Items 1 to 4 are each a reversible pick of the coordinator under the owner's rule; the owner may change it. The owner's rule: do what most comparable products do. The behavior of the agents app of today is not a reason.

1. **The permission mode of a new thread.** A new thread starts in the default mode of its provider. The runner adds no permission rule of its own (rule 5). Each driver lists the modes of its provider. The app can change the mode of each thread, and set a default for each repository. The majority starts guarded, not with full access: Claude Code starts in `auto` (code.claude.com/docs/en/permission-modes), Codex CLI in workspace-write with `on-request` approvals (developers.openai.com/codex/agent-approvals-security), Gemini CLI asks (`general.defaultApprovalMode`), and Cursor asks before a terminal command (cursor.com/docs/agent/security). T3 Code alone starts with full access.
2. *(Item 2 is open: question 7.1.)*
3. **Keep the Mac awake while a turn runs.** On, on power only. A closed lid still sleeps. The majority holds an idle-sleep assertion only while a turn runs (T3 Code `caffeinate -i -w`, Codex `PreventUserIdleSystemSleep`). No majority exists for the default: T3 Code on, Conductor on when plugged in, Codex off. Power only avoids a drained battery on a trip, and Conductor gates on power too.
4. **A turn cut by a runner restart.** It resumes by itself, with a note to the agent that its last turn was cut. Never for a thread that the owner cancelled or that waits for an answer. After 3 crash recoveries in a row, the thread waits for the owner. No majority exists: T3 Code resumes by itself, on by default, and waits after 3 crash recoveries in a row. Claude Code background sessions wait for a reply. The Claude SDK has an opt-in `CLAUDE_CODE_RESUME_INTERRUPTED_TURN`. An update of the runner then costs no click. The limit and the two exceptions are the rules that T3 Code wrote down from its own failures.
5. **The store is one SQLite database through `bun:sqlite`.** A pick of this draft, from the measurement and rule 2 (section 5.2). The store is private to the runner and is not on the wire. A change before the first release costs no data. After it, a change needs a move of the files on each Mac.

## 7. Open questions

Each one has a recommendation.

1. **Does a thread go on when the desktop app quits?** Two answers: the runner is a program of its own that starts at login, or it is a child of the app. No majority exists: Claude Code's `claude agents` uses a separate supervisor process, the Claude desktop app interrupts a local turn on quit, and T3 Code runs its server as a child of the app, with an optional launchd service that starts at login. This choice is costly to undo: it sets how the runner installs, updates and starts. Recommendation: a program of its own, started at login (a launchd agent), because the phone reads and steers a Mac thread through the hub only while the runner runs.
2. **How does the app on the same Mac reach the runner, and how does the runner know the owner?** Two answers: a Unix socket in the data folder of the runner, or a port on `127.0.0.1` with a token. A Unix socket with file mode `0600` lets only the user of the Mac connect, and a web page in a browser cannot open it. A localhost port is open to each process of the Mac and to a web page through DNS rebinding, so it needs a token and a check of the `Host` and `Origin` headers. Public advisories on DNS rebinding against local servers exist, for example the report of Google Project Zero on the Transmission client in 2018. The cost of a socket: a renderer of Electron cannot fetch from it, so the main process of the shell (decision 0010) passes the requests on. Recommendation: a Unix socket, because the file mode is the check of the owner and no web page can reach it. No measurement exists for either choice. This question stays out of each issue file.

## 8. Waves

No time is given: no measured base exists for one.

The owner's review of this spec is open. So the issue files cover only the parts that no open question in section 7 changes.

| Issue | What it builds | Why no open question changes it |
|---|---|---|
| [01](issues/01-queue-trial.md) | The queue of a thread. Done in PR 429 | The owner picked plain TypeScript |
| [02](issues/02-store.md) | The store: the tables, the append that owns `seq`, one transaction for each command, the read after a cursor | The store is the same for a launchd agent and a child of the app, and for each line to the app |
| [03](issues/03-claude-driver.md) | The Claude driver over the Agent SDK, with the sink and the contract test of the `Driver` | A driver has no socket and no process life of its own |
| [04](issues/04-restart-rule.md) | The restart rule as a pure function | A restart happens in each answer of question 7.1: a crash, an update, a log out |
| [05](issues/05-keep-awake.md) | The keep-awake: the decision as a pure function, and the holder | It runs inside the runner, however the runner starts |
| [06](issues/06-thread-host.md) | The thread host: queue, store and driver for one thread, the routes of the other commands, the start from the store | It has no socket. Each line calls it |

These parts wait for the owner's answers:

| Part | It waits for |
|---|---|
| How the runner starts and stops: a launchd agent, or a child of the app, and the update of the runner | Question 7.1 |
| The server of the paths of protocol section 5.11 on the same Mac, and the check of the owner | Question 7.2 |
| The line to the hub | The spec of the hub copy, the sign-in spec, and protocol question 7.1 |
| The default mode of each repository, and the setting screen of the keep-awake | The screens of a thread |
| The Codex and ACP drivers, and a question from the agent | The drivers spec |

| Wave | Issues |
|---|---|
| 1 | Issue 01, done |
| 2 | Issue 02: the store. Issue 03: the Claude driver. Issue 04: the restart rule. Issue 05: the keep-awake. The four do not depend on each other |
| 3 | Issue 06: the thread host, on issues 02, 03 and 04 |
| Later | The start of the runner, the server on the same Mac and the line to the hub. They wait on the questions in the table above |

## 9. Done when

1. A test of the thread host with the fake driver sends a message, steers, queues two messages and cancels a turn, and the store then holds the entries in order with no gap.
2. A test kills the store in the middle of a command (a transaction that does not commit) and opens it again: the command left no entry and no receipt, and a retry of it runs one time.
3. The restart rule gives `resume` or `wait` for each case of section 5.5.
4. The contract test of the `Driver` passes for the fake driver and for the Claude driver on the recordings of `tests/fixtures/sdk`.
5. A read after each cursor of a log of 5,000 entries from the store gives the same entries as the whole log cut at that cursor.
6. `bun preflight` passes.

## 10. Out of scope

- The Codex and the ACP drivers: the drivers spec.
- The copy on the hub, the mailbox and push: the spec of the hub copy.
- The pairing of a runner and the sign-in of a device: the sign-in spec.
- The tools for threads and child threads: the spec of those tools.
- The desktop shell and its screens: the spec of the desktop shell.
- The host runner and its move to rule 1 of the protocol: a spec of its own (decision 0014, decision 4).
- A move of a thread to another runner, and a restore of a log from its copy.
- A runner on Linux or Windows. The keep-awake and the data folder are for macOS.
