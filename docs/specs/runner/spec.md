# Spec: the runner on the Mac

Status: a draft. The owner's review of it is open. Section 6 holds the decisions that are made. Section 7 keeps the two questions that the owner answered on 2026-12-20, with their options and data. The issue files in `issues/` build the parts. Each issue file names its pull request when it lands.
Date: 2026-12-20.

This is the second of eight specs for threads that a person drives (decision [0014](../../decisions/0014-thread-system-plan.md), decision 1). It builds on [the thread protocol](../thread-protocol/spec.md). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Decision [0007](../../decisions/0007-the-runner-owns-its-threads.md) says that the runner owns the log of its threads. This spec makes the runner exact. The runner is the program on the Mac that keeps the log of each thread on disk and runs one queue for each thread. It drives the agent through a driver, serves the app on the same Mac with the thread protocol, and opens one line to the hub.

The build of this spec adds the folder `runner/`. It changes `chat/protocol` only through the protocol spec (decision 0014, decision 5). It adds no hub route. The hub side of the line is the spec of the hub copy.

The spec is a success when all of these are true:

1. A thread on the Mac runs a Claude turn from a `message.send`, and its log is on disk.
2. A kill of the runner in the middle of a turn loses no entry that the runner wrote, and no receipt.
3. After the kill, the restart rule decides for each thread: the turn goes on by itself, or the thread waits for the owner.
4. A reader of the log on disk gets the same entries as a reader of the stream, from any cursor.

## 2. Facts

A pinned link to a public repository names its commit. The facts of other products were read on 2026-12-20.

| Fact | Where |
|---|---|
| The queue of one thread exists, with no I/O. It takes `message.send`, `queue.remove` and `turn.cancel`, and talks to the agent through a `Driver` with `start`, `steer` and `stop`. The runner calls `ended` when a turn ends | `runner/queue/types.ts`, `runner/queue/queue.ts` (PR 429) |
| The fixes of the queue call the driver first and make the entries after it. The append of the store gives each entry its `seq` | `runner/queue/queue.ts` on the branch of PR 436 |
| The rule of one effect, the refusals that depend on a state, and the fall-back of `steer` and `interrupt` to `auto` are pure functions | `chat/protocol/commands.ts` (`decide`, `refuseForState`, `sendHow`) |
| The entry, the log, the cursor and the state of a thread have zod schemas | `chat/protocol/thread.ts` |
| The frames of the line of the runner and the rules of the copy are pure functions. A batch holds at most 500 entries and 1 MB | `chat/protocol/line.ts`, `chat/protocol/copy.ts` |
| An approval has no `expired` state. `cancelled` means "The run ended before the owner answered" | `chat/protocol/events.ts` (`ApprovalState`) |
| The host drives Claude with one `query()` of the Agent SDK in streaming input mode. The prompt is an input queue that stays open, so a steer reaches the live turn as a user message with priority `next` | `platform/runtime/sdk-runner.ts` |
| The event mapper lives in `chat/server/mapper.ts`, and `@jrnxf/agents/chat/server` exports `createEventMapper`. `platform/runtime/map-events.ts` only wraps it to add `costWeight` from `platform/budget/prices`. With no `costWeight`, each weight is 0 | `chat/server/mapper.ts`, `platform/runtime/map-events.ts` |
| A resume of the SDK takes a session id. The effort does not stay in a session, so the host sends it on each query | `platform/runtime/sdk-runner.ts`, `platform/runtime/options.ts` |
| The host interrupts a turn with `Query.interrupt()`. A cut turn ends with a result whose terminal reason is `aborted_tools` or `aborted_streaming` | `platform/runtime/sdk-runner.ts`, `platform/runtime/send-now.ts` |
| One contract file proves a rule for two adapters of one interface | `platform/runtime/runner-contract.ts` |
| The repository pins `@anthropic-ai/claude-agent-sdk` 0.3.332 and needs Bun 1.4.5 or later. `bun:sqlite` comes with Bun | `package.json` |
| `agents/no-raw-sql` runs only on `platform/**` and `scripts/**`. `agents/drizzle-run` runs on all files, and its message names `run()` from `platform/db/pool` | `.oxlintrc.json`, `scripts/lint/agents-plugin.ts` |
| On an Apple silicon Mac with Bun 1.4.3, 5,000 appends of a 500-byte entry took these times. A JSON lines file with an `fsync` after each took 92 ms to 205 ms. SQLite in WAL mode with `synchronous=FULL` and one transaction for each entry took 254 ms. A read of the 100 entries after a cursor took 1.5 ms from the file and 0.2 ms from SQLite. The file read parses the whole file. Each number is under 0.06 ms for one append | A measurement for this draft on 2026-12-20, two runs. The script is not in the repository, and Bun 1.4.3 is older than the repository needs. Issue 02, item 6 adds the script and measures again |
| On macOS, `fsync` does not flush the cache of the drive: "the drive itself may not physically write the data". `F_FULLFSYNC` does. SQLite uses `F_FULLFSYNC` only when `fullfsync` (or `checkpoint_fullfsync`, for a checkpoint) is on, and both are off by default | [Apple `fsync(2)`](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/fsync.2.html), [sqlite.org/pragma.html](https://sqlite.org/pragma.html#pragma_fullfsync) |
| A new Claude Code session starts in the `auto` permission mode since v2.1.283. A repository's `.claude/settings.json` cannot set `auto` or `bypassPermissions` as the default mode | [code.claude.com/docs/en/permission-modes](https://code.claude.com/docs/en/permission-modes) |
| The pinned SDK loads the user, project and local settings when `settingSources` is omitted: "When omitted, all sources are loaded (matches CLI defaults)" | `sdk.d.ts` of `@anthropic-ai/claude-agent-sdk` 0.3.332, line 2465. [code.claude.com/docs/en/agent-sdk/claude-code-features](https://code.claude.com/docs/en/agent-sdk/claude-code-features): "Omitting `settingSources` is equivalent to `["user", "project", "local"]`" |
| T3 Code passes `["user", "project", "local"]` as `settingSources` | [t3code `ClaudeModeAvailability.ts`, line 112](https://github.com/pingdotgg/t3code/blob/7a8c9769b6a87673479416f132cff03956553441/apps/server/src/orchestration-v2/Adapters/ClaudeModeAvailability.ts#L112) |
| Claude Code shows no workspace trust dialog and no approval of `.mcp.json` servers in an SDK session. So the hooks and MCP servers of a repository run on the first turn | [code.claude.com/docs/en/permissions](https://code.claude.com/docs/en/permissions#what-runs-before-you-trust-a-folder): "not in `claude -p` or SDK sessions". [code.claude.com/docs/en/security](https://code.claude.com/docs/en/security): "A `-p` session shows neither prompt" |
| Codex CLI in a git folder starts with writes limited to the workspace and `on-request` approvals: "Defaults include no network access and write permissions limited to the active workspace" | [developers.openai.com/codex/agent-approvals-security](https://developers.openai.com/codex/agent-approvals-security) |
| Gemini CLI asks before a tool call by default. `general.defaultApprovalMode` is `"default"`, which "prompts for approval" | [gemini-cli `docs/cli/settings.md`, line 30](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/docs/cli/settings.md?plain=1#L30) |
| Cursor asks before a terminal command: "By default, terminal commands need your approval" | [cursor.com/docs/agent/security](https://cursor.com/docs/agent/security) |
| T3 Code starts with full access: `DEFAULT_RUNTIME_MODE` is `"full-access"` | [t3code `providerPolicy.ts`, line 32](https://github.com/pingdotgg/t3code/blob/7a8c9769b6a87673479416f132cff03956553441/packages/contracts/src/providerPolicy.ts#L32) |
| T3 Code holds an idle-sleep assertion with `exec caffeinate -i -w` on the pid of its server. Its setting `keepAwakeWhileAgentsWork` is on by default | [t3code `KeepAwake.ts`, line 79](https://github.com/pingdotgg/t3code/blob/7a8c9769b6a87673479416f132cff03956553441/apps/server/src/background/KeepAwake.ts#L79), [t3code `settings.ts`, line 1511](https://github.com/pingdotgg/t3code/blob/7a8c9769b6a87673479416f132cff03956553441/packages/contracts/src/settings.ts#L1511) |
| Codex holds `PreventUserIdleSystemSleep` behind the experimental feature `prevent_idle_sleep`, with `default_enabled: false` | [codex `features/src/lib.rs`, lines 3001 to 3017](https://github.com/openai/codex/blob/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/features/src/lib.rs#L3001-L3017), [codex `sleep-inhibitor/src/macos.rs`, line 26](https://github.com/openai/codex/blob/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/utils/sleep-inhibitor/src/macos.rs#L26) |
| Conductor has an experimental setting "Caffeinate while agents are running", which "Shuts off below 10% battery". With remote control on, "a plugged-in Mac now stays awake". The default of the setting: no primary source found | [conductor.build/changelog/0.50.0-steering](https://www.conductor.build/changelog/0.50.0-steering), [conductor.build/changelog/0.95.0-agents-that-manage-your-local-workspaces](https://www.conductor.build/changelog/0.95.0-agents-that-manage-your-local-workspaces) |
| After a restart, T3 Code sends the prompt of a cut turn again by itself. It stops after 3 tries (`MAX_RESENDS = 3`). An upgrade does not use up a try | [t3code `ProviderRuntimeRecoveryService.ts`, lines 63, 511 and 1039](https://github.com/pingdotgg/t3code/blob/7a8c9769b6a87673479416f132cff03956553441/apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts#L63) |
| T3 Code has the setting `continueThreadsAfterServerUpdate`, on by default. A project can override it. The recovery passes the setting of the project as `enabled` | [t3code `settings.ts`, lines 1507 and 1327](https://github.com/pingdotgg/t3code/blob/7a8c9769b6a87673479416f132cff03956553441/packages/contracts/src/settings.ts#L1507), [t3code `ProviderRuntimeRecoveryService.ts`, lines 1163 and 1193 to 1197](https://github.com/pingdotgg/t3code/blob/7a8c9769b6a87673479416f132cff03956553441/apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts#L1193-L1197) |
| The pinned SDK takes `spawnClaudeCodeProcess`, a function that starts the Claude Code process. So the host of the SDK picks how the process starts | `sdk.d.ts` of `@anthropic-ai/claude-agent-sdk` 0.3.332, line 2661 |
| Whether the Claude Code process of the SDK ends when its parent is killed: no primary source found | — |
| Claude Code background sessions stop at a shutdown. A stopped session restarts from its saved conversation when the owner replies | [code.claude.com/docs/en/agent-view](https://code.claude.com/docs/en/agent-view) |
| The Claude SDK has an opt-in `CLAUDE_CODE_RESUME_INTERRUPTED_TURN`: "Set to `1` to automatically resume if the previous session ended mid-turn" | [code.claude.com/docs/en/env-vars](https://code.claude.com/docs/en/env-vars) |
| Claude Code's `claude agents` runs background sessions under "a separate supervisor process" | [code.claude.com/docs/en/agent-view](https://code.claude.com/docs/en/agent-view) |
| The Claude desktop app interrupts a local turn when it quits: "a turn interrupted by quitting Desktop" | [code.claude.com/docs/en/desktop](https://code.claude.com/docs/en/desktop) |
| The T3 Code desktop app starts its server as a child process. An optional launchd service starts the server at login (`RunAtLoad`) | [t3code `DesktopBackendManager.ts`, line 564](https://github.com/pingdotgg/t3code/blob/7a8c9769b6a87673479416f132cff03956553441/apps/desktop/src/backend/DesktopBackendManager.ts#L564), [t3code `bootService.ts`, lines 71 and 195](https://github.com/pingdotgg/t3code/blob/7a8c9769b6a87673479416f132cff03956553441/apps/server/src/cloud/bootService.ts#L71) |

## 3. Terms

The terms of [the protocol spec](../thread-protocol/spec.md) (section 3) hold. This spec adds:

| Term | Meaning |
|---|---|
| Driver | The part that runs a turn with one provider. The Claude driver is the first. The drivers spec adds Codex and ACP |
| Thread host | The part of the runner that holds one thread: its queue, its log, its driver and its state |
| Store | The file on disk that holds the logs, the receipts, the queues and the driver data of all threads of one runner |
| Cut turn | A turn that has an entry with its turn id in the log and no `result`, because the runner stopped |
| Restart recovery | A start of the runner that finds a cut turn and resumes it. A crash and a clean stop (an update) both count |
| Keep-awake | The part that holds an idle-sleep assertion of macOS while a turn runs |

## 4. Rules

1. **The store comes first.** An entry, a receipt and a change of the queue reach the store before any reader or the hub sees them. A receipt goes back to the sender only after the store holds it.
2. **One step is one write.** A step is one command, the end of one turn, or one restart outcome. The entries, the receipt and the queue change of one step go to the store in one transaction. After a crash, the store holds all of them or none. One exception: a `resume` writes its count of restart recoveries in a write of its own, before the driver call (section 5.5).
3. **One lane for each thread.** All writes of one thread go through one serial lane in the thread host. The queue's entries and the driver's events share that lane. The append stages an entry and writes nothing. It takes the `seq` from the last `seq` of the lane, staged or committed. The commit of the step writes the staged entries. A failed commit stops the thread host. It starts again from the store, as after a crash.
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

The store is one SQLite database for each runner. It lives in the data folder of the runner: `~/Library/Application Support/agents/runner/store.db` on macOS. The name "agents" stays until the final name (decision 0014, decision 7). An environment variable can set another folder, for tests.

**Durability.** The store survives a kill of the process and a loss of power. It runs in WAL mode with `synchronous=FULL`, `fullfsync=ON` and `checkpoint_fullfsync=ON`. On macOS, `fsync` alone does not flush the cache of the drive, so a loss of power can lose a committed row (section 2). A lost receipt breaks protocol rule 6: a retry of its command would run a second time. A reversible pick of the coordinator. The owner may change it.

Its tables:

| Table | What it holds | Key |
|---|---|---|
| `threads` | The id, the log id, the provider, the place, the last `seq`, the archived mark, the count of restart recoveries in a row | The thread id |
| `entries` | Each entry of each log, as its JSON text, with its turn id | The thread id and the `seq` |
| `receipts` | Each command and its receipt, for the life of the thread (protocol rule 6) | The thread id and the command id |
| `queued` | The messages that wait for their turn, in order, and the turn that runs or none | The thread id and the place in the order |
| `driver` | What the driver needs to resume a thread, such as the Claude session id. Also the process group id of the agent process that runs, with the start time of that process. The shape of the rest belongs to each driver | The thread id |
| `runner` | The id of the runner: a UUID that the runner makes at its first start. One row | None: the table holds one row |

- **The id and the name of the runner** (the owner's answer, 2026-12-20). `GET /v1/info` and the `hello` frame give both. The id is a UUID that the runner makes at its first start and keeps in the `runner` table. The hub pairs with this id (the sign-in spec), so a new id breaks the pairing. An owner who deletes `store.db` gets a new id too. The name is the computer name of the Mac (`scutil --get ComputerName`), read at each start, so a rename of the Mac shows at the next start. The name is not stored.
- A torn write cannot happen in SQLite: a transaction that did not commit before a crash is gone after it (rule 2). So the runner needs no repair of a last line.
- A read after a cursor is one query on the key. A cursor with another log id gets a `reset`, as protocol section 5.1 says.
- `thread.delete` removes the rows of the thread in one transaction. The receipt of the delete stays, in the same transaction, so a retry of the delete gets it (protocol rule 6).
- The host of today uses Postgres. The runner on the Mac has no Postgres, so the store does not use the `platform/db` layer. It writes its queries with Drizzle and its `bun-sqlite` driver (`drizzle-orm` 0.45.4 has it). The PRAGMAs go through `exec`.
- The lint rules of the queries cover `platform/**` today, and their messages name the Postgres helper (section 2). Issue 02 extends them to `runner/**`.

Why SQLite, not a JSON lines file for each thread: the speed does not decide it (section 2). Each append is under 0.06 ms in both. Rule 2 decides it. One command writes several entries, a receipt and a change of the queue. SQLite writes them in one transaction. A file needs a mark for the end of each group and a repair of a torn group at start. The receipts would need a scan of the whole file or a second file. Section 6, item 5 keeps this pick.

### 5.3 The driver

The interface of `runner/queue/types.ts` stays: `start(turn, message)`, `steer(turn, message)` and `stop(turn)`. `start` and `steer` resolve when the driver took the request. `stop` resolves only when the turn ended and the agent process exited, so two agents never run on one session. The spec adds `resume(turn, data, note)`: start a turn on the saved session of a thread, with a note to the agent. The restart rule uses it.

The spec adds what a driver gives back, through a sink that the thread host gives it when it makes the driver:

- `event(turn, event)`: a stored event of the turn, which the thread host appends.
- `live(turn, delta)`: a delta, which never reaches the store.
- `ended(turn, outcome)`: the end of the turn. The thread host first stages the `result`, and then calls `ended` of the queue. So the `user.message` of the next turn gets a higher `seq` than the `result`. It commits the `result`, the entries of that step and the new queue state in one transaction (rule 2). The same write closes each pending approval of that turn. When the `run.cancel` of the turn is in the log already, a success result is written as an interrupt (`aborted_tools`), with the spend that it shows: the queue can take a cancel while the driver gives its result, and the log then says that the owner stopped the turn.
- `approval(turn, request)`: a question about a tool call. The thread host appends an `approval` event with an id and the state `pending`. Then it waits for an `approval.answer` that names that id (protocol section 5.5).
- `saved(data)`: the data that the driver needs to resume the thread later. The thread host keeps it in the `driver` table.
- `process(pid)`: the process group id of the agent process that the driver started. The thread host reads the start time of that process (`proc_pidinfo`, or `ps -o lstart=`). It keeps both in the `driver` table. The group stays kept after its turn ended, while it can still exist: a shell that the agent started in the background keeps Claude Code open (next list). The `process` call of the next turn replaces it, and the thread host ends the group before, if it is still kept. A call that comes after its turn ended ends the group at once, when its leader still runs. When the leader exited, the thread host has no start time to check, and the driver ends the group at the end of the query.
- `exited(pid, { at, gone })`: the agent process exited at `at`, and the driver ended what it left in its group. When `gone` is true, no process of the group ran at that end, so the group cannot exist any more: the thread host clears the process group from the `driver` table, and no later end and no restart check spans the time after it. When a process was left, the group stays kept, with `at` as the bound of its span (section 5.5).

A driver also lists `modes`: the permission modes of its provider, with the default mode of the provider.

**The Claude driver** runs the Agent SDK:

- One `query()` in streaming input mode for each live turn, as the host does. `steer` pushes a user message with priority `next`. `stop` calls `Query.interrupt()`, waits for the end of the query and the exit of Claude Code, and ends the process group of a process that still runs after a grace time. At the end of each query, also after a stop, the driver ends the background shells that Claude Code left (see the next item).
- **The end of a turn.** The turn ends at the final result of its query: a result with no queued turn, as Claude Code ends a turn at its result. The driver closes the input there and calls `ended`, so the thread goes idle and the next queued message starts. Claude Code exits when its input closes, unless a shell that it started in the background still runs. Measured on claude 2.1.332: a `sleep` in the background kept the process open after the success result. When the shell ended, Claude Code gave one more turn of its own (a `task_notification`, then a model call and a second result), and then exited. That process belongs to the session, as a background shell stays in a Claude Code session. No turn of the thread owns that turn of its own, and in the mode `acceptEdits` or `bypassPermissions` it can run tools with no approval. So at the first message after the final result that starts a turn (the `task_notification`, an `init`, or any model output), the driver aborts the query, which kills the process, before the model call. The driver then ends the shells. The next turn waits up to the exit grace (5s) for that process to exit by itself, and then aborts it, so two Claude Code processes never write one session. A delete, a failed step, a runner stop and the restart check end it too (section 5.5).
- **The cost of this pick to the owner.** A process that the agent started in the background lives only until the next message of the thread. A dev server or a watcher dies at the next message: "start the server", then "open the page" fails, because the server is gone when the second turn starts. The next message also waits up to 5s for the open process. And the turn that Claude Code starts by itself when a shell ends is stopped before its model call, so the agent does not react to the end of the shell until the next message. Claude Code keeps a shell across turns and reacts to its end. Keeping it would need one long-lived query for each session. A reversible pick of the worker. The owner may change it.
- **The resume after a stopped shell.** Measured on claude 2.1.332: the first query after such an abort gives a turn of its own for the stopped shell before the answer. It is a `task_notification` with the status `stopped`, then a success result with an empty text, no model call and `origin.kind` `task-notification`. The driver skips a result with that origin and no model call since the result before it, until the turn has its own result, as it skips the replay of a defer. The skipped turn leaves no other event: with no model call, it maps to no step, no cost and no rate sample. A notice turn with a model call counts only when it took the prompt, by the read-back of the next item.
- **The read-back of each user message.** The driver starts Claude Code with `--replay-user-messages` (`extraArgs` of the SDK), and gives each user message that it writes, the prompt and each steer, a uuid of its own. Claude Code reads a message back (`SDKUserMessageReplay`, `isReplay: true`, with that uuid) when a turn takes it: at the start of its own turn, or after a tool result when it folds a steer into the turn that runs. A result before the read-back of each message is the result of a turn without that message, so the turn does not end there, and the driver keeps the input open. A result before the prompt read-back never counts as its answer. After a final result with unread messages, the driver waits up to 30s for the next read-back. The last assistant message preceded the next read-back by 29ms and 33ms in the two recordings below, including the intervening result. A late read-back would fail a sound turn, and no known path leaves a message unread, so the limit leaves wide room for a starved host. It ends at the read-back, before the next answer. If the wait expires or the stream ends with unread messages, the driver fails the turn and names the unanswered drafts, unless the owner stopped it. The count of queued turns misses such a message. Measured on claude 2.1.332 with Haiku (recordings `steer-late`, `steer-tool` and `notice-prompt`, about 0.004 USD in all): a steer that came as the answer ended was queued before the result, and the result still said no queued turn. A prompt that came as a notice turn ran (a `task_notification` with a model call) was queued too, and the notice result said no queued turn. In both, the read-back came after that result, at the start of the turn of the message. A separate direct CLI call showed that an empty message gets a read-back and a turn too.
- **A background subagent keeps the turn open.** Its steps belong to the turn, and the mapper keeps it in its state (`backgroundAgents`). The turn ends at the first final result after the last background subagent ended, or at the end of the stream.
- **A stop before the final result.** The turn waits for the exit of Claude Code, as before. A success result that comes after the stop ends the turn as an interrupt would (`aborted_tools`), with the spend that it shows, because the host wrote `run.cancel` by then. A stop after the final result finds no turn.
- It makes its event mapper with `createEventMapper` from `@jrnxf/agents/chat/server`. It imports nothing from `platform/`.
- It passes no `costWeight`, so each weight is 0. The weights serve the budget of the host. The cost of a thread on the Mac belongs to the limits of a subscription, which the drivers spec owns.
- It gives the session id to the thread host through the sink (`saved(data)`). The thread host keeps it in the `driver` table (rule 4). A later turn resumes that session.
- It passes the permission mode of the thread when the owner set one. Else it passes no mode, and Claude decides (rule 5, section 6 item 1).
- It loads the settings of the owner: `settingSources` with `user`, `project` and `local`. So a thread acts as Claude Code does in the same folder on the same Mac. This is the default of the SDK when the option is omitted, and the pick of T3 Code (section 2). A reversible pick of the coordinator. The owner may change it.
- **The trust gap.** An SDK session shows no workspace trust dialog. So the hooks and MCP servers of a repository run on its first turn (section 2). The runner does not close this gap. The spec of the thread screens adds a trust step before the first thread in a new folder.
- It sends the effort on each query (section 2).
- **Its own process group.** It starts the Claude Code process through `spawnClaudeCodeProcess`, in a process group of its own (section 2). It gives the process group id to the thread host through `process(pid)`. No primary source says that this process ends with a killed runner. So a later start must end it (section 5.5). A reversible pick of the coordinator. The owner may change it.
- **Its background shells.** Claude Code 2.1.322 starts each shell of its Bash tool in a new session, and leaves the background jobs of a shell running after it exits (issue 06, the measure). The shell exits at once, so such a job is in no group of Claude Code and under no process of it. macOS hides the environment of an Apple binary such as `/bin/sleep`, so a mark in the environment cannot find the job either. So the driver sets `CLAUDE_CODE_SHELL` to a small script of its own. The script writes the start time of its shell (`ps -o lstart=` in UTC) to a file named by the id of the shell, which is the id of the session and group of the shell. The file is in the record folder of the Claude Code process that started it (`$PPID`). The driver makes that folder when it starts Claude Code. The `ps` call takes about 2 ms for each Bash call. Then the script runs the real shell in the same process. The end of a group also ends each process in a group of that record, and each process under them, by the rule of section 5.5. The records are in the folder `shells` of the data folder. The driver uses the folder only when the runner user owns it and no group or other user can write it, because Claude Code runs the script in it. The driver writes the script to a temp file and renames it, so a Claude Code never runs a half-written script. A failed write of a record prints nothing into the output of the command. The driver sets `CLAUDE_CODE_SHELL` only when a bash or zsh can run (Claude Code ignores a shell that does not work) and the folder is safe. Otherwise it logs the reason, and the background jobs run on as before. At start, after the restart rule, the runner removes each record whose Claude Code no longer runs, unless the store still names that process: a thread that failed in the start window opens again, and its restart rule reads that record and removes it. A reversible pick of the worker. The owner may change it.
- Its tests use the recordings of `tests/fixtures/sdk` through a fake SDK, as the host tests do. One contract file proves the rules of the `Driver` for the fake driver and for the Claude driver.

**What stays with the drivers spec**: the Codex and the ACP drivers, and the map from their output to the events. Also a question from the agent to the owner (protocol question 7.6). Also the limits of a subscription, the cost of a turn, and the list of models of each provider.

### 5.4 The thread host

One thread host holds one thread. It is code with no socket: the line to the app and the line to the hub call it.

- At `thread.create`, it writes the thread row and `thread.start`, makes the driver of the provider, and sends the first message.
- It sends `message.send`, `queue.remove` and `turn.cancel` to the queue. It writes the entries and the receipt that the queue gives back in one transaction (rule 2).
- It does the other commands itself:
  - `approval.answer` goes to the driver.
  - `option.set` and `thread.update` write `thread.update`.
  - `turn.retry` starts the last `user.message` again.
  - `thread.delete` stops the driver and removes the thread.
- Each command passes `decide` of the protocol first. A known id gets its first receipt from the `receipts` table, with no second effect.
- The events of the driver sink go through the same serial lane as the commands (rule 3).
- After each change, it gives the whole state of the thread to its readers (protocol section 5.3).
- At start, it rebuilds the queued messages of a thread from the `queued` table and the kept receipts from the `receipts` table. The turn of the queue comes from the restart outcome, never from the saved state (section 5.5).

The queue of today keeps its state and its receipts in memory. The thread host needs to make a queue from a saved state. The queue also needs a `resume(turn, data, note)` entry point. It runs in the serial lane of the queue, calls `resume` of the driver, and sets the turn that runs. So a `message.send` during a resumed turn goes to the queue, as during any turn. It gives back the first entry of the new turn: a `run.start` that the runner writes, with `resumed` true (section 5.5). Both are small changes of `runner/queue/`, in issue 06.

**The order of the driver call and the commit.** PR 436 sets the order in `runner/queue/queue.ts`. The queue calls the driver first and waits until the driver took the request. Then it makes the entries, and the append stages them (rule 3). The thread host then commits the entries, the receipt and the queue change in one transaction. So no entry names a turn that the driver refused.

A crash between the driver call and the commit leaves this:

- The driver may have sent the message to the Claude session. The store holds no entry, no receipt and no queue change of the command.
- The restart rule finds no entry of that turn, so it finds no cut turn. The thread is idle.
- A retry of the command with the same id finds no receipt, so it runs again. If the Claude session kept the first message, the agent sees that message two times.
- The log and the receipts still hold one effect. Done-when item 2 covers the store only.
- A first turn has no saved session. So the driver starts a new session for it, and a retry cannot send it two times into one session.
- The draft id of the message already reaches `driver.start`. So a later check of the session needs no change of the `Driver` interface.

A crash between `driver.stop` and the commit of a `turn.cancel` leaves a second case:

- The store holds no `run.cancel` of the turn. So the restart rule gives `resume`, and the cancelled turn goes on.
- A retry of the `turn.cancel` names the old turn. That turn now has a `result`, so the retry is refused.
- The window lasts as long as the stop: it waits for the agent to exit, up to about 20s. The owner can cancel the resumed turn.

These gaps are known. A fix needs a write before the driver call and a check of the session at start. No driver gives such a check today. Recommendation: accept both gaps for this spec, and look at them again in the drivers spec. A reversible pick of the coordinator. The owner may change it.

### 5.5 The restart rule

At start, the runner reads each thread. A thread whose log has a turn with no `result` goes through the restart rule, a pure function.

**The agent process left from before.** Before any resume, the runner reads each process group id and its start time from the `driver` table. It ends the group unless the kept start time is before the last boot (`sysctl -n kern.boottime` on macOS, `btime` of `/proc/stat` on Linux), or another process has that id now: a process with that id that runs with another start time. The leader may have exited, as Claude Code does at the end of a turn, while its background shells still run. The end counts a root only in the group or in a shell group in the record of that process (section 5.3), and only when it started inside the span of that group. Then it adds each process under a root, with no upper bound, so a later child of a job ends too. Then it waits until each one is gone.

The span of the group of the agent starts at the kept start time. It ends at the latest start of a process in that group. While the leader runs, that is now. At the end of each query, the driver waits for Claude Code to exit and ends the group with that exit as the bound. It then tells the thread host (`exited`, section 5.3), which clears the row when the group is gone. An end of the thread host before that report (the next turn, a stop, a delete, a failed step) uses now while the leader runs, and the exit that the driver told when it exited. With no exit told, it uses the restart bound below, not now: an idle thread can keep a row for hours. The kernel gives out a group id only when the group is empty, so a process that took the id later started after that bound. At a restart with no leader, the runner does not know when Claude Code exited. The bound is then the last start that it knows (the kept start, the record folder or the last shell) plus 10 minutes, the default limit of one foreground Bash call. That is a margin, not a proof: a tool that Claude Code started later in its own group runs on after the restart.

The span of a shell group starts at the start time in the record of the shell. Its end depends on the process with the id of the shell now:

- The shell runs (the same start time): now.
- Another process has the id (another start time): the start of that process. The group was empty when the kernel gave out the id, so no process of the shell is in it.
- No process has the id: the start of the shell plus a margin, and no later than the end of the turn when the runner knows it. A shell lives for one Bash call: up to 2 hours for a `run_in_background` call (the Bash tool schema of the SDK), or longer when `BASH_MAX_TIMEOUT_MS` in the environment of the runner raises the limit of a foreground call. So the margin is 2 hours, or that limit. It is a margin, not a proof. It is false in three cases, and in each a job that starts later runs on after the end: a leak, never the end of another process.
  - A child of the shell starts the job after a delay, and its own parent exits first.
  - At a restart after a crash, no Claude Code enforces the Bash timeout, so the shell can live longer.
  - `BASH_MAX_TIMEOUT_MS` is set in the settings files of Claude Code, which the runner does not read.

Two reads of the start of one process can differ. macOS keeps the wall time at fork, so each read gives the same second. procps-ng 4.0.4 on Linux gives `btime` of `/proc/stat` plus the whole seconds since boot, and both parts are cut to whole seconds. So a read there can be 1 second before the wall clock: in CI, 22 of 40 reads of a new process gave the second before the wall clock, and the boot time had a fraction of about 0.5. The kernel works out `btime` from the wall clock at each read, so a clock adjustment can move it by 1 second, and in CI one shell read as two starts 1 second apart (its record and the process table). So each check allows 1 second. Two starts within 1 second are the same process. Each lower bound of a span is 1 second earlier. The bound before another process that has a shell id is 1 second earlier too. An earlier lower bound adds no process of another owner, because the group did not exist before the agent or the shell started.

The same end runs when the process of the next turn comes, at a stop, at a runner stop and at a delete, for a group that is still kept. macOS reuses a process id, so the id alone can name a process of the owner. So a resume never runs a second agent on the session of a first one. The process group of a turn stays in the `driver` table after the `result` of that turn while it can still exist: until the driver tells that the group is gone, or the process of the next turn replaces it. So the restart check also ends a shell that a crash left. A runner stop writes nothing, so the row stays for the restart check.

A known limit is left. An owner process can take the id of a shell that exited, lead a group, and exit while a child of it runs on in that group, all inside the span of the shell. The end then kills that child. The same holds for an owner process that takes the id of a shell or of the agent within 2 seconds of its start (1 second of slack on reads cut to whole seconds), which then counts as that process. The id must first go round all the ids. On one Mac, the runner tests used about 54 ids a second, so a round took about 31 minutes. The same Mac had 6 owner groups with no leader in 329 groups, and 1 of them started in the last hour. Before this rule, each of the 163 owner group leaders that started in the last hour was at risk. A reversible pick of the coordinator. The owner may change it.

At most one turn with no `result` has no `run.cancel` entry: the turn that ran. A cancelled turn can also have no `result`. This happens when the runner stopped after the cancel and before the driver ended the turn.

The input of the rule for each thread:

- The turns with no `result`, and whether each one has a `run.cancel` entry.
- Whether an approval of the turn that ran is open: an `approval` event of that turn with no `approval.update` of its id.
- The count of restart recoveries in a row.
- The owner setting "resume a cut turn" for the repository of the thread.

Its output gives `end` for each cancelled turn with no `result`. For the turn that ran, it gives `resume` or `wait`. With no turn that ran, it gives `none` for it.

| Case | Output |
|---|---|
| No turn with no `result` | `none` |
| A cancelled turn with no `result` (a `run.cancel` entry of that turn) | `end` for that turn |
| The turn that ran, and an approval of that turn is open | `wait` |
| The turn that ran, and 3 restart recoveries in a row before this one | `wait` |
| The turn that ran, and the owner turned "resume a cut turn" off | `wait` |
| The turn that ran, in any other case | `resume` |

Each output that ends a turn writes its `result`, with the status `error` and the terminal reason `runner_restart`. For `resume`, the app shows an error on a turn whose work goes on in the next turn. Its subtype gives the reason:

| Output | Subtype |
|---|---|
| `end` | `runner_restart_cancel` |
| `resume` | `runner_restart_resume` |
| `wait` with an open approval or question | `runner_restart_approval` |
| `wait` after 3 restart recoveries | `runner_restart_limit` |
| `wait` with the setting off | `runner_restart_setting` |
| `wait` with no saved session or no `run.start` | `runner_restart_no_session` |

When more than one reason to wait holds, the first in this order names the subtype: approval, no session, limit, setting. No session comes before the limit and the setting, because with no session no count and no setting can resume the turn.

Each output is one step of rule 2, so its writes commit in one transaction. Each write of a `result` also writes an `approval.update` in the state `cancelled` for each pending approval of that turn, before the `result`, so the `result` stays the last event of the turn. This holds for the normal end of a turn too (section 5.3). So an approval that stays open after a cancel never makes a later cut turn wait.

- For `end`, the runner writes the `result`. It does not call `ended` of the queue. The cancel already started the next queued message, in the same write as the `run.cancel`.
- For `resume`, the runner first writes the count plus 1, in a write of its own (rule 2). So a crash inside the resume step still counts toward the limit. Then it calls `resume(turn, data, note)` of the queue. It passes a new turn id, the saved driver data and the note. The note says: "Your last turn was cut by a restart of the runner. Go on from where you stopped." Then the runner commits three things in one transaction: the `result` of the old turn, the first entry of the new turn and the new queue state.
- The first entry of the new turn is a `run.start` that the runner writes, with `resumed` true. It takes `model` and `tools` from the last `run.start` of the log, and `sessionId` from the `driver` table. The note goes to the driver only, as the prompt of the resume. The runner writes no `user.message` for it. So the note never shows as the owner's words, and `turn.retry` still starts the owner's last message. The `run.start` of the driver for that turn follows it, as on any resume. The driver picks the `resumed` value of its own `run.start`, because the client handles both. A reversible pick of the coordinator. The owner may change it.
- For `wait`, the runner commits the `result`.
- A crash can come before the driver saves its session or writes its first `run.start`, most often in the first turn of a thread. Then the runner has no data for a resume and no fields for its `run.start`. The rule gives `wait` with the subtype `runner_restart_no_session`.
- After a `wait`, the thread waits for the next command of the owner. The queued messages stay. A `message.send` of the owner starts the first queued message and queues its own, as PR 436 makes it.
- A turn that ends with its own `result` sets the count to 0.
- For `resume`, the queued messages start after the resumed turn, as at the end of any turn.

After the rule, the turn of the queue is the new turn of a `resume`, or none. The saved queue state never sets it, because the saved turn and the log can disagree after a cancel.

**An open approval after a restart.** The protocol refuses a command whose turn has ended (protocol section 5.5). A crashed driver also has no live `query()` that can take `approval.answer`. So the runner closes the approval and ends the turn. The owner then answers with a new message. The coordinator's pick names the state "expired". The protocol has no such state, so the runner uses `cancelled`, which means the same (section 2). A path that keeps the turn open and serves the answer with a resume of the session can come later, as an additive change. A reversible pick of the coordinator. The owner may change it.

**An open question after a restart.** A question of the agent (thread protocol 7.6) follows the same path: the runner closes it with a `question.update` in the state `cancelled`, and the turn waits with the subtype `runner_restart_approval`. A new subtype would need new copy in each app, and the copy of that subtype ("waited for you") fits a question too. A reversible pick. The owner may change it.

A clean stop also counts as a restart recovery, so 3 updates in a row during one long turn make the thread wait. T3 Code does not count an upgrade (section 2). A clean stop that writes the cut itself can fix this later.

Section 6, item 4 holds the pick.

### 5.6 The keep-awake

The runner holds one idle-sleep assertion of macOS while any turn runs and the Mac is on power. It lets the assertion go when the last turn ends or when the Mac goes on battery. A closed lid still sleeps: an idle-sleep assertion does not stop the sleep of a closed lid.

- The decision is a pure function: the number of turns that run, the power source, and the setting. Its output: hold, or let go.
- The holder runs `caffeinate -i -w <pid of the runner>`, as T3 Code does. So the assertion ends with the runner, also after a crash. The builder may use the IOKit call through `bun:ffi` in its place, if the issue file finds a reason.
- The setting is on, on power only. The owner can turn it off, or turn on "also on battery".

Section 6, item 3 holds the pick.

### 5.7 The line to the app on the same Mac

The runner serves the paths of protocol section 5.11 for a runner: `GET /v1/threads/:thread/events` (SSE) and `POST /v1/threads/:thread/commands`, with the rest of that table. The same client code reads the runner and the hub.

The app reaches the runner over a Unix socket in the data folder of the runner, with file mode `0600` (the owner's answer to question 7.2, 2026-12-20). The file mode is the check of the owner. `Bun.serve` binds the socket with mode `0755`, so the runner creates it in a folder of mode `0700` and sets the socket to `0600` with `chmod` before it accepts a connection. macOS checks the mode on each connect: a connect to a socket that the user cannot write fails with `EACCES`. It is a security boundary: a person who can send a command to the runner can run code on the Mac. HTTP and SSE run over the socket as over a port: `Bun.serve` and `fetch` take a `unix` path. A renderer of Electron cannot open the socket, so the main process of the shell (decision 0010) passes its requests on.

### 5.8 The line to the hub

The runner opens the line of protocol section 5.7 to the hub that it paired with. It answers `want` with entries from the store, sends `state` at each change, and takes `command` frames into the thread host. The thread host orders them with the commands of the app (protocol rule 2). The pairing is the sign-in spec. The hub side is the spec of the hub copy. A runner with no hub works alone (decision 0007, item 7).

## 6. Decisions

### The runner is plain TypeScript

In the review of the list of specs on 2026-12-19, the owner picked "a trial first" for Effect. The first task of the runner build writes the queue of a thread two times, plain and with Effect, against the same tests. On 2026-12-20 the owner picked plain TypeScript from the result (decision [0015](../../decisions/0015-the-runner-is-plain-typescript.md)). The wire stays plain (decision 0011).

### A cancel and the queue

An accepted `turn.cancel` stops the turn that it names, and only that turn. The next queued message then starts the next turn, as at the normal end of a turn. A message that the owner does not want any more leaves the queue with `queue.remove`.

The owner's rule for a choice of product behavior is to do what most comparable products do. The behavior of the run page of today is not a reason, because the run page is replaced. Three products were read on 2026-12-20:

| Product | After a cancel, a queued message | Source |
|---|---|---|
| Claude Code (CLI) | Starts the next turn | [Its public changelog, line 1858](https://github.com/anthropics/claude-code/blob/2e0468c387578a14e6f5facb759beb661cccb7cb/CHANGELOG.md#L1858) and [line 10487](https://github.com/anthropics/claude-code/blob/2e0468c387578a14e6f5facb759beb661cccb7cb/CHANGELOG.md#L10487): "Fixed a queued message being sent without the interrupted tool's result when pressing Esc while a tool was running", and "Fixed Remote Control stop/interrupt from claude.ai not fully canceling the CLI session the same way local Esc does, causing queued messages to never advance after interrupting a stuck tool or prompt" |
| Gemini CLI | Starts the next turn | A cancel calls `onCancelSubmit(false)` ([`useGeminiStream.ts`, line 1036](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/packages/cli/src/ui/hooks/useGeminiStream.ts#L1036)). The handler keeps the queue ([`AppContainer.tsx`, line 1595](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/packages/cli/src/ui/AppContainer.tsx#L1595): "user is in control"). [`useMessageQueue.ts`, line 75](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/packages/cli/src/ui/hooks/useMessageQueue.ts#L75) sends the queue when the stream is idle |
| Codex CLI | Goes back to the input box as an editable draft | [codex `input_restore.rs`, line 433](https://github.com/openai/codex/blob/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/tui/src/chatwidget/input_restore.rs#L433): "restore them into the composer separated by newlines rather than auto-submitting the next one" |

Two of the three start the next queued message, so the runner does that. Codex is the exception. The same changelog gives two more notes:

- In Claude Code, a person can pull a queued message back into the box before the turn ends. Its words: "Use Up arrow to pull queued messages back for editing" ([line 11995](https://github.com/anthropics/claude-code/blob/2e0468c387578a14e6f5facb759beb661cccb7cb/CHANGELOG.md#L11995)).
- Its cloud sessions cancel a queued message on Stop. Its words: "Fixed pressing Stop while a self-hosted runner was still starting not cancelling the queued message" ([line 5923](https://github.com/anthropics/claude-code/blob/2e0468c387578a14e6f5facb759beb661cccb7cb/CHANGELOG.md#L5923)).

A cancel in Cursor was not documented in a source that could be read.

The run page of today does the other thing: its `stop()` takes the queue back and ends the run (`docs/specs/interactive-session.md`). It moves to this rule when the host runner moves to the thread protocol (decision 0014, decision 4).

### The other decisions

Items 1 to 4 are each a reversible pick of the coordinator under the owner's rule. The owner may change each one. The owner's rule: do what most comparable products do. The behavior of the agents app of today is not a reason.

1. **The permission mode of a new thread.** A new thread starts in the default mode of its provider. The runner adds no permission rule of its own (rule 5). Each driver lists the modes of its provider. The app can change the mode of each thread, and set a default for each repository. The majority starts guarded, not with full access. Claude Code starts in `auto`, and Codex CLI in workspace-write with `on-request` approvals. Gemini CLI asks before a tool call, and Cursor asks before a terminal command. T3 Code alone starts with full access. Section 2 gives the source of each.
2. **The runner is a program of its own, started at login (a launchd agent).** The owner's answer to question 7.1, 2026-12-20. A thread goes on when the desktop app quits. The phone reads and steers a Mac thread through the hub while the app is closed. The shell of decision 0010 installs the launch agent, starts it when it is not running, and watches it. Decision 0010 calls this "start the runner". The runner binary lives outside the app bundle, so an update of the app does not cut a turn. An update of the runner itself goes through the restart rule (section 5.5).
3. **Keep the Mac awake while a turn runs.** On, on power only. A closed lid still sleeps. The majority holds an idle-sleep assertion only while a turn runs (T3 Code `caffeinate -i -w`, Codex `PreventUserIdleSystemSleep`, Conductor "Caffeinate while agents are running"). No majority exists for the default. T3 Code is on and Codex is off. For Conductor, no primary source for the default was found. Power only avoids a drained battery on a trip. Conductor also gates on power: its setting shuts off below 10% battery, and its remote control keeps only a plugged-in Mac awake.
4. **A turn cut by a runner restart.** It resumes by itself, with a note to the agent that its last turn was cut. Never for a turn that the owner cancelled or that waits for an answer. One known gap: a crash between the stop and the commit of a cancel resumes the turn (section 5.4). After 3 restart recoveries in a row, the thread waits for the owner. No majority exists. T3 Code resumes by itself and stops after 3 tries. Claude Code background sessions wait for a reply. The Claude SDK has an opt-in `CLAUDE_CODE_RESUME_INTERRUPTED_TURN`. With this pick, an update of the runner costs the owner no click. The limit and the two exceptions follow T3 Code.
   - **The owner setting "resume a cut turn".** It is on by default. Each repository can override it. With the setting off, a cut turn waits for the owner. T3 Code has the same setting, on by default, with an override for each project (section 2). A reversible pick of the coordinator. The owner may change it.
5. **The store is one SQLite database through `bun:sqlite`.** A pick of this draft, from the measurement and rule 2 (section 5.2). The store is private to the runner and is not on the wire. A change before the first release costs no data. After it, a change needs a move of the files on each Mac.

### The questions of this draft

This draft asked the owner two questions as section 7. The owner answered both on 2026-12-20. Other files name them as questions 7.1 and 7.2, so they keep the numbers here.

- **Question 7.1: does a thread go on when the desktop app quits?** The owner's answer: a program of its own, started at login (section 6, item 2).
   The options and the data: Two answers exist. The runner is a program of its own that starts at login. Or the runner is a child of the app. No majority exists. Claude Code's `claude agents` uses a separate supervisor process. The Claude desktop app interrupts a local turn on quit. T3 Code runs its server as a child of the app. An optional launchd service of T3 Code starts the server at login. This choice is costly to undo: it sets how the runner installs, updates and starts. Recommendation: a program of its own, started at login (a launchd agent). The phone reads and steers a Mac thread through the hub only while the runner runs.
- **Question 7.2: how does the app on the same Mac reach the runner, and how does the runner know the owner?** The owner's answer: a Unix socket of mode `0600` (section 5.7).
   The options and the data: Two answers exist. One is a Unix socket in the data folder of the runner. The other is a port on `127.0.0.1` with a token. A Unix socket with file mode `0600` lets only the user of the Mac connect. A web page in a browser cannot open it. A localhost port is open to each process of the Mac, and to a web page through DNS rebinding. So it needs a token and a check of the `Host` and `Origin` headers. Public advisories on DNS rebinding against local servers exist. An example is the report of Google Project Zero on the Transmission client in 2018. The cost of a socket: a renderer of Electron cannot fetch from it. So the main process of the shell (decision 0010) passes the requests on. Recommendation: a Unix socket, because the file mode is the check of the owner and no web page can reach it. No measurement exists for either choice.

### The owner's answers of 2026-12-20

The owner answered these in the review of issues 07 and 08 on 2026-12-20. Each one is costly to undo.

1. **How the launch agent is installed.** A plist in `~/Library/LaunchAgents`, loaded with `launchctl bootstrap`. The plist names a runner binary outside the app bundle ("The other decisions", item 2), so an update of the app does not replace the binary of a running runner. Not `SMAppService`: its `BundleProgram` names a path inside the app, and it works reliably only in an app that is signed and notarized ([issue 07](issues/07-launch-agent.md)).
2. **The id and the name of the runner.** A UUID made at the first start, kept in a new `runner` table of the store. The name is the computer name of the Mac, read at each start (section 5.2).
3. **The summary of a thread and the version of a request.** Protocol section 5.8 names `threadSummarySchema`, and protocol section 5.10 names the header `Protocol-Version: <n>`. A request with no header counts as version 1. The protocol spec records both (its section 6, items 7 and 8).

## 7. Open questions

None is left. The owner answered questions 7.1 and 7.2 on 2026-12-20. Section 6, "The questions of this draft", keeps their options and data.

## 8. Waves

No time is given: no measured base exists for one.

Issues 02 to 06 were written while questions 7.1 and 7.2 were open, so each holds under both answers. The parts that need the answers get their own issue files.

| Issue | What it builds | Why it held under both answers of section 7 |
|---|---|---|
| [01](issues/01-queue-trial.md) | The queue of a thread. Done in PR 429 | The owner picked plain TypeScript |
| [02](issues/02-store.md) | The store: the tables, the append that owns `seq`, one transaction for each command, the read after a cursor | The store is the same for a launchd agent and a child of the app, and for each line to the app |
| [03](issues/03-claude-driver.md) | The Claude driver over the Agent SDK, with the sink and the contract test of the `Driver` | A driver has no socket and no process life of its own |
| [04](issues/04-restart-rule.md) | The restart rule as a pure function | A restart happens in each answer of question 7.1: a crash, an update, a log out |
| [05](issues/05-keep-awake.md) | The keep-awake: the decision as a pure function, and the holder | It runs inside the runner, however the runner starts |
| [06](issues/06-thread-host.md) | The thread host: queue, store and driver for one thread, the routes of the other commands, the start from the store | It has no socket. Each line calls it |

These parts wait:

| Part | It waits for |
|---|---|
| How the runner starts and stops as a launchd agent, and the update of the runner | [Issue 07](issues/07-launch-agent.md), on the list paths of issue 08 |
| The server of the paths of protocol section 5.11 on the Unix socket | [Issue 08](issues/08-socket-server.md), on issue 06 |
| The line to the hub | The spec of the hub copy, the sign-in spec, and protocol question 7.1 |
| The default mode of each repository, and the setting screens of the keep-awake and of "resume a cut turn" | Settings of the desktop shell ([its section 5.14](../desktop-shell/spec.md), [its issue 10](../desktop-shell/issues/10-settings.md)) |
| The trust step before the first thread in a new folder (section 5.3) | The screens of a thread |
| The Codex and ACP drivers, a question from the agent, and the cost of a turn | The drivers spec |

| Wave | Issues |
|---|---|
| 1 | Issue 01, done |
| 2 | Issue 02: the store. Issue 03: the Claude driver. Issue 04: the restart rule. Issue 05: the keep-awake. The four do not depend on each other. Issues 02 and 03 wait for PR 436 |
| 3 | Issue 06: the thread host, on issues 02, 03 and 04 |
| 4 | [Issue 08](issues/08-socket-server.md): the server on the Unix socket, on issue 06 |
| 5 | [Issue 07](issues/07-launch-agent.md): the runner as a launch agent, on issue 08 and its list paths |
| Later | The line to the hub. It waits on the specs in the table above |

## 9. Done when

1. A test of the thread host with the fake driver sends a message, steers, queues two messages and cancels a turn. The store then holds the entries in order with no gap.
2. A test kills the store in the middle of a command (a transaction that does not commit) and opens it again. The command left no entry and no receipt, and a retry of it runs one time.
3. The restart rule gives `none`, `end`, `resume` or `wait` for each case of section 5.5.
4. The contract test of the `Driver` passes for the fake driver and for the Claude driver on the recordings of `tests/fixtures/sdk`.
5. The store holds a log of 5,000 entries. A read after each cursor gives the same entries as the whole log cut at that cursor.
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
