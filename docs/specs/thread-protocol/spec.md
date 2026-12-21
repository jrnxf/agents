# Spec: the thread protocol

Status: a draft. The owner's review of it is open. Section 6 holds the decisions that are made. Section 7 holds the questions that are open. The parts that hold under every open option are built from the issue files in `issues/`. Each issue file names its pull request when it lands.
Date: 2026-12-19.

This is the first of eight specs for threads that a person drives. The layout is in [the issue tracker note](../../agents/issue-tracker.md). The issue files in `issues/` cover only the parts that no open question changes (section 8).

## 1. Objective

Decision [0007](../../decisions/0007-the-runner-owns-its-threads.md) says that the runner owns the log of its threads and that the hub has a copy. Decision [0011](../../decisions/0011-a-plain-event-wire.md) says that the wire is plain events with a cursor. This spec makes both exact: what a thread is, what crosses each line between two parts, and which part may write what.

The build of this spec changes `chat/protocol` and `chat/client` only. It adds no runner and no hub route. Each later spec builds on its types.

The spec is a success when all of these are true:

1. One schema checks each message on each line at run time, and the protocol has a version number.
2. A test gives a log to a second reader by its cursor, with a command from a mailbox between, and uses no socket. The copy equals the log.
3. The same command sent two times has one effect.
4. The chat UI of today still shows a host run with no change of its behavior.

## 2. Facts

| Fact | Where |
|---|---|
| The protocol is 1,094 lines of types. Nothing checks a message at run time | `chat/protocol`, counted on 2026-12-19 |
| A session is history, then live frames, from a cursor. The page keeps the last cursor and gives it back | `chat/protocol/session.ts` (`SessionSource.subscribe`) |
| A session can be a chain of logs. A frame names its log in `segment`, and a step number is unique within one segment | `chat/protocol/session.ts` (`SessionFrame`) |
| A stored event has a `seq` in its run. A delta has none and never replays. A `snapshot` frame gives what is open at a join | `chat/protocol/events.ts`, `chat/protocol/stream.ts` |
| A message that waits for its turn is not in the transcript. Each `session` frame gives the whole queue | `chat/protocol/session.ts` (`QueuedDraft`) |
| A page changes a session through seven functions: `send`, `cancel`, `answerApproval`, `removeQueued`, `upload`, `setOption`, `retry`. Only a draft has an id that the page makes | `chat/protocol/session.ts` (`SessionSource`) |
| The client subscribes again from its last cursor after a drop, and it starts from null after a `reset` | `chat/client/session-stream.ts` (`follow`) |
| A file under `chat/` may import npm packages. zod 4 is a dependency | `scripts/lint/agents-plugin.ts` (`chat-wall`), `package.json` |
| One contract file proves a rule for two adapters of one interface | `platform/runtime/runner-contract.ts` |
| Codex gives a client `turn/start`, `turn/steer` and `turn/interrupt`, items that start and complete with deltas between, and token counts for a thread | The app-server schemas of its public repository, read on 2026-12-19 |
| ACP gives a client `session/prompt`, `session/cancel`, and updates for a message chunk, a thought chunk, a tool call and a tool call update. Version 1 documents no send during a turn | Its public schema, read on 2026-12-19 |
| T3 Code gives each command an id that the client makes. A stored receipt answers a retry | Its public repository at `v0.1.17`, `docs/internals/00_glossary.md` |
| A long thread is several megabytes of stored items in a desktop agent app. A full replay of it is large on a mobile network | A count taken on 2026-12-19. The owner keeps counts of their own use out of the repository |

## 3. Terms

| Term | Meaning |
|---|---|
| Thread | One conversation with an agent, in one place. It has one owner |
| Runner | A program on a machine that does the work of a thread there. It owns each thread that it runs |
| Hub | The server that is always on. It has a copy of each thread and a mailbox |
| App | A program that shows threads and sends commands. It runs no work |
| Log | The list of the entries of a thread, in order. Only the owner adds to it |
| Entry | One event in a log, with its number and its time |
| Turn | The work of the agent from one start to its result. In the client it is a segment |
| State | What a thread can do now, and its queue. It is not in the log |
| Command | A request to change a thread. It has an id that its sender makes |
| Receipt | The answer of the runner to a command: accepted or refused |
| Mailbox | The commands that wait on the hub for a runner |
| Copy | What the hub holds of a thread: its entries and its last state |
| Line | A connection between two parts. Three lines exist: app to runner, app to hub, runner to hub |
| Source | A part that an app reads threads from: a runner or the hub |

## 4. Rules

1. **One writer.** Only the runner that owns a thread adds an entry to its log or changes its state. The hub and each app only read them.
2. **Each change is a command.** An app changes a thread only with a command. The runner does one command of a thread at a time, in the order in which it takes them. A command from the mailbox and a command from the app on the same Mac get their order there. So nothing merges.
3. **The stream is the truth.** The answer to a command says only that the runner took it. What the command did shows in the stream.
4. **A copy never leads.** The hub stores what the runner sends. When a copy and its log differ, the copy is wrong.
5. **A reader can always continue.** A reader that stops asks for all entries after its cursor. An entry never changes after the runner wrote it.
6. **A sender can always retry.** A command with an id that the runner knows gets its first receipt again and has no second effect.
7. **The protocol only grows.** Within one version, a change adds an event type or an optional field. A reader ignores a field that it does not know, and it keeps and skips an event type that it does not know.
8. **The hub owns its own data.** The mailbox, the seen marks and the push state belong to the hub. It may write them.

## 5. Design

### 5.1 The thread and its log

- A thread has an id, a UUID. The part that creates the thread makes it. So an app can create a thread on a Mac that sleeps: the command waits in the mailbox with the id in it.
- A thread has one owner for its whole life. No thread moves to another runner (section 10).
- A log has an id of its own, made with the thread. A runner that must build a log again gives it a new id, and each reader then starts from the beginning (`reset`).
- An entry is `{ seq, at, turn?, event }`:
  - `seq`: a whole number. The first entry has 1, and each next entry has one more. There is no gap.
  - `at`: the time in milliseconds on the clock of the runner.
  - `turn`: the id of the turn that the event belongs to. An event between two turns has none.
  - `event`: the event, as section 5.2 lists.
- A cursor is the log id and a `seq`. An app treats it as text that it gives back.
- An entry has a size limit (question 7.4).

### 5.2 Events

| Group | Events | Who writes them | State today |
|---|---|---|---|
| Thread | `thread.start`, `thread.update`, `user.message`, `pr.link` | The runner | `user.message` exists. The others are new |
| Turn | `run.start`, `step.start`, `step.end`, `tool.input`, `tool.result`, `approval.request`, `approval`, `approval.update`, `question`, `question.update`, `step.usage`, `cost`, `result`, `background.agents`, `steer`, `steer.read`, `steer.remove`, `steer.drop`, `steer.now`, `note`, `run.cancel` | The runner, from the output of its driver | `question` and `question.update` are new (question 7.6). The others exist |
| Host | `sandbox`, `sandbox.network`, `sandbox.profile`, `model.refusal`, `model.spend`, `check`, `chat.show`, `rate_limit.sample`, `mirror_error` | The host service | All exist |
| Live | The deltas of text, thinking, tool output and a command | The runner | All exist. They have no entry |

A turn of a runner thread is a segment, as a run of a host chat is today. Its first event is `run.start` and its last is `result`. A turn that the runner resumes after a restart starts with two `run.start` entries: one that the runner writes, with `resumed` true, and one of the driver ([the runner spec](../runner/spec.md)). So the client shows a runner thread with the reducers that it has. A field that only one provider has is optional. The spec of the drivers gives the map from the output of Codex and of ACP to these events.

The new events:

- `thread.start`: the first entry. It holds the title, the runner, the place (the repository, the branch and the folder), the provider, the model, the permission mode and, for a child thread, its parent.
- `thread.update`: a change of the title, the model, the permission mode or the archived mark. It holds only the fields that changed.
- `question`: the agent asks the owner one to four questions, and its turn waits (question 7.6). It holds an `id`, the `step` and `toolUseId` of the call, `questions` and the state `pending`. Each question has the shape of the Agent SDK's AskUserQuestion input: `question`, `header`, `options` (2 to 4, each with `label`, `description` and an optional `preview`) and `multiSelect`.
- `question.update`: the question closed. Its state is `answered`, `skipped` or `cancelled` (the turn ended first). An answered one holds `answers`, one reply for each question in order: `{ labels }` for the picked options, `{ text }` for the owner's own text, or `{ skipped: true }` for a question that the owner skipped. A reply holds exactly one of these fields. A skip and a cancel hold `answers: null`. So a reader of the log shows the card in its last state, and `replayQuestions` gives that state. A reader that meets a close state it does not know shows the card as closed, not as pending.

- `pr.link`: the thread has a pull request (tools for threads spec 5.9). It holds `repository` (`owner/name`), `number`, `url`, `title` and `by`. `by` is `open` (a tool of the thread opened it), `link` (a tool linked it) or `branch` (an open pull request has the branch of the thread as its head). A reader maps an unfamiliar `by` to `unknown` (rule 7). For known values a screen says "Opened #421" or "Linked #421" from the entry alone. The runner writes one for each pull request of a thread. The schema is `prLinkEventSchema` in `chat/protocol/schema.ts`.

The additions to events that exist:

- `user.message` gets `command`, the id of the command that sent it, and `notes`, the notes on parts of the output. The notes spec gives the shape of a note.
- `user.message` gets an optional `from` (tools for threads spec 5.8): who sent a message that is not the owner's words. It is `{ kind: "thread", thread, toolUseId }` for a tool of another thread, or `{ kind: "watch", repository, number }` for the watch of a pull request. A screen shows a message with `from` as a notice, never as a message of the owner. A `from` of a kind that a reader does not know passes the schema: the reader keeps the message and shows a plain notice. A known kind must fit its shape. One schema, `messageFromSchema` in `chat/protocol/schema.ts`, serves `user.message`, `thread.create` and `message.send`.
- `approval` gets `options`, a list of `{ id, label, kind }` with a kind of `allow_once`, `allow_always`, `reject_once` or `reject_always`. With no list, the two answers of today stand. Codex and ACP both give such a list.

### 5.3 The state of a thread

The state is the `session` frame of today: the state name, what the thread can do now, its options and its queue. The runner keeps it and sends it whole at each change. It is not in the log, because a queued message that the owner removed is not history.

Each draft in `queued` may carry the same `from` as `user.message` (section 5.2). This lets the app show the sender while a notice waits in the queue. An unfamiliar kind gets a plain notice. Older frames without `from` still parse.

The hub adds three fields when it serves a thread from its copy:

| Field | Meaning |
|---|---|
| `owner` | The runner of the thread, whether its line is open now, and when the hub last heard from it |
| `copy` | The `seq` and the time of the last entry that the hub holds |
| `mailbox` | The commands for this thread that wait on the hub, or that the runner refused. The whole list, as `queued` |

So a message from the phone has states that the owner can see, with the fields that exist plus `mailbox`:

1. In `mailbox`, as waiting: at the hub.
2. In `queued`, or in the transcript as a `user.message` with its `draftId`: taken by the Mac.
3. In `mailbox`, as refused, with the reason.

#### The changes of the place

The `session` frame of a thread whose place has a folder has an optional `changes` field. The runner reads it from git. It is not in the log, because git holds it. The field has three forms:

| Form | Meaning | What the panel shows |
|---|---|---|
| Left out | No list: the place has no folder or no git, or the source does not read changes | "No changes yet." |
| `"reading"` | No read has succeeded since the first reader opened the stream | A skeleton of the switch and three rows. After 15s in `"reading"`, a retry notice fills the switch slot and the rows stay in place. |
| An object | The lists below, possibly empty | The list |

An app tells "not read yet" (`"reading"`) from "read, and empty" (an object with empty lists) by the form. A failed first read keeps `"reading"` through retries. Only a successful read that finds no git clears the field.

The object has one field for each view:

- `uncommitted`: each change of the work tree against `HEAD`, with the untracked files that git does not ignore.
- `branch`: each change since the branch left its base: the work tree against the merge-base of `HEAD` and the base branch. The base is the first of these that exists and is not the current branch: the branch that `origin/HEAD` names, `origin/main`, `origin/master`, `main`, `master`. The remote comes first, so a stale local `main` never wins. With no base, the field is left out.

Each list holds `files` and `more`. A list keeps at most 200 files, in path order. `more` counts the rest. A path is one row in a list. A file has:

| Field | Meaning |
|---|---|
| `path` | The path from the top of the work tree |
| `added`, `removed` | The lines added and removed. 0 and 0 for a file with `binary` or `uncounted` |
| `new` | `true` for a file that the base of the view does not have |
| `deleted` | `true` for a file that the work tree does not have |
| `binary` | `true` for a binary file: git counts no lines in it |
| `uncounted` | `true` for a new text file that the runner did not count: over 8MB, or past the budget of 32MB that one read counts. A later read may count it |
| `uncommitted` | `branch` only: `true` when the file also has a change against `HEAD` |

A mark that is not `true` is left out. A rename shows as a delete and a new file. An untracked file that the index lost (`git rm --cached`) is one row with no `new` and no `deleted` mark: git compares the work tree file with the old blob of each view. Appending one line counts as one addition and no removals. Identical contents count as zero additions and zero removals.

```json
{
  "type": "session",
  "state": "idle",
  "changes": {
    "uncommitted": {
      "files": [
        { "path": "src/login.ts", "added": 4, "removed": 1 },
        { "path": "fixtures/dump.sql", "added": 0, "removed": 0, "new": true, "uncounted": true }
      ],
      "more": 0
    },
    "branch": {
      "base": "origin/main",
      "files": [
        { "path": "fixtures/dump.sql", "added": 0, "removed": 0, "new": true, "uncounted": true, "uncommitted": true },
        { "path": "logo.png", "added": 0, "removed": 0, "new": true, "binary": true },
        { "path": "src/login.test.ts", "added": 12, "removed": 0, "new": true },
        { "path": "src/login.ts", "added": 4, "removed": 1, "uncommitted": true },
        { "path": "src/old.ts", "added": 0, "removed": 30, "deleted": true }
      ],
      "more": 0
    }
  }
}
```

Before the first read: `{ "type": "session", "state": "idle", "changes": "reading" }`. The other fields of the frame are left out of the examples.

When the runner reads:

- When a reader opens the stream of the thread.
- After a tool result, at most once each 500ms.
- At each turn end.
- When a file of the work tree changes, or `HEAD`, the index, `packed-refs` or the ref of the current branch or of a base, about 200ms after the last change. A change to a path that git ignores does not count. In a linked worktree, the refs and `packed-refs` are in the shared git folder, and the runner watches them there. So a `reset --soft`, an `update-ref` or a fetch that moves the base reads at once.
- As a safety net, 5s after a read ends. A timeout doubles the very next wait, up to 60s. A successful read resets the wait to 5s.

The runner watches and reads only while at least one reader is open. When the last reader leaves, it clears the list, so a new reader never sees an old one: it gets `"reading"` first. A read has a limit of 2s and never overlaps another read. It counts the lines of new files a few at a time, within its budget, and keeps the counts of a file while its size and time stay the same. A failed read keeps the last list. A new `session` frame goes out only when the lists changed.

Each stream of the thread counts as a reader, the tail stream of a waiting row too (section 5.4). The runner cannot tell a stream that shows the panel from one that does not: `tail=` is also how a phone opens a thread.

A later view, such as the changes of the last turn, is one more optional field beside `branch`. An app that does not know a field ignores it (rule 7).

### 5.4 How an app reads a thread

An app reads a thread from a source with one call, as today: `GET /v1/threads/:thread/events`, an SSE stream. The frames are the session frames of today: `clock`, `session`, each entry as an `event` frame with its cursor, `snapshot`, `live`, the deltas, and `reset`.

- An entry frame: `event:` is the type of the event, and `id:` is the cursor of the entry. Its data is the event with three more fields: `seq`, `loggedAt` (the `at` of the entry) and `turnId` (the `turn` of the entry). An entry that belongs to no turn, such as `thread.start` or a `thread.update` sent during a turn, has no `turnId`. The name is not `turn`, because a `step.start` has a `turn` field of its own. A delta frame keeps its field `turn` for the same id. An app names the turn of `turn.cancel` (its field `turn`) with the `turnId` of an entry.

- `after=<cursor>`, or the `Last-Event-ID` header: all entries after the cursor, then live.
- No cursor: the whole log, then live.
- `tail=<n>`: the log from the start of the turn that is `n` turns before the last one, then live. The source sends one new frame first, `gap`, with the cursor before the first entry that it sends.
- `GET /v1/threads/:thread/history?before=<cursor>&turns=<n>` gives older entries as JSON, a page of whole turns, and the cursor for the page before it.

The tail exists because a full replay of a long thread is large (section 2). A phone opens a thread at its end.

A delta has no cursor. A reader that joins in the middle gets a `snapshot`. The hub passes deltas on only while an app watches the thread there.

### 5.5 Commands and receipts

A command is `{ id, thread, type, ... }`. The sender makes the id, a UUID. An app sends it with `POST /v1/threads/:thread/commands`, to the runner or to the hub.

| Command | What it holds | The function of today |
|---|---|---|
| `thread.create` | The runner, the place, the provider, the model, the permission mode, and a first message. Optional: `parent`, the id of the parent thread, `from` (section 5.2), and `title`, which the runner copies to `thread.start` | New |
| `message.send` | A draft with its id, text, attachments and notes, and `how`: `auto`, `steer` or `interrupt`. Optional: `from` (section 5.2) | `send` |
| `queue.remove` | The id of a queued message | `removeQueued` |
| `turn.cancel` | The id of the turn | `cancel` |
| `turn.retry` | Nothing | `retry` |
| `approval.answer` | The id of the approval, the answer or an option id, and a note | `answerApproval` |
| `question.answer` | The id of the question, and `skip` or `{ answers }` with one reply for each question (`{ labels }`, `{ text }` or `{ skipped: true }`) | New |
| `option.set` | The id of an option and its value | `setOption` |
| `thread.update` | A title, or the archived mark | New |
| `thread.delete` | Nothing | New |
| `pr.merge` | `repository`, `number` and `when`: `now`, `green` (merge when the checks pass) or `off` (take back "merge when green"). Optional: `head`, the head commit that the owner saw. The runner then merges only that commit | New (tools for threads spec 5.9) |
| `pr.ready` | `repository` and `number`. The pull request leaves the draft state | New (tools for threads spec 5.9) |
| `pr.fix` | `repository`, `number` and `on`, a boolean: auto-fix of the pull request on or off | New (tools for threads spec 5.9) |

The three `pr.*` commands have their own schema, `prCommandSchema` in `chat/protocol/commands.ts`. No runner runs them yet, so they are not in `commandSchema`: a runner of today answers each one with a refused receipt, code `command_unknown`. The task that adds their handler moves them into `commandSchema`. Only the tool server and the watch may set `from`. The [child thread tools task](../thread-tools/issues/03-child-threads.md) will make the app socket refuse `thread.create` and `message.send` with `from` (tools for threads spec 5.8).

A receipt is `{ command, state, reason?, seq? }`. The state is `accepted` or `refused`. A refusal has a code and a message. `seq` is the last entry that the command wrote, when it wrote one.

- The runner answers the request with the receipt. The hub answers with the mailbox state `waiting` (section 5.6), which is not a receipt. The receipt comes later through the mailbox.
- The runner keeps each receipt with its thread, for the life of the thread. The same id again gets the same receipt. The same id with another body is refused.
- A command that depends on a state names it. `approval.answer` names its approval, `question.answer` names its question, and `turn.cancel` names its turn. The runner refuses a command whose approval has an answer already, whose question has closed, or whose turn has ended. So an old command from the mailbox cannot hit a new state.
- The runner refuses a `question.answer` whose replies do not fit the question (`answer_invalid`): a count that differs from the questions, a label that is not an option of its question, a label twice, or two labels for a question with one choice. The labels of one question are unique, and so are the question texts of one event: the schema of the `question` event refuses a twin.
- `message.send` with `steer` or `interrupt` falls back to `auto` when no turn runs.

The client keeps the seven functions of the session seam. Six of them send a command. `upload` sends a file with `POST /v1/attachments`.

### 5.6 The mailbox

- The hub checks the sign-in and the schema of a command, and that the runner of its thread is known. It does not check the state of the thread: its copy can be behind. The runner decides.
- The hub stores the command as an entry of the mailbox, `waiting`, with the time that it came.
- The hub sends the waiting commands of a runner down its line, in the order in which they came. The runner answers each with a receipt.
- An accepted command leaves the mailbox. A refused one stays, with its reason, until its sender removes it.
- A send can happen two times, after a drop. Rule 6 makes that safe.
- An app can take back a waiting command that the hub has not sent yet: `DELETE /v1/threads/:thread/mailbox/:command`. After the send, the app uses a normal command, such as `queue.remove`.
- A waiting command does not expire (question 7.2).
- A command with attachments keeps their bytes on the hub. The runner gets them before it accepts the command.

### 5.7 How the copy follows a log

The runner opens one line to the hub and keeps it open (question 7.1). The frames are JSON.

| Direction | Frame | Meaning |
|---|---|---|
| Runner to hub | `hello` | The version, and the id and the name of the runner |
| Hub to runner | `welcome` | The version |
| Runner to hub | `index` | For each thread: its log id, its last `seq` and its summary |
| Hub to runner | `want` | A thread, and the `seq` that the copy holds |
| Runner to hub | `entries` | The entries of one thread after that `seq`, in order. At most 500, and at most 1 MB |
| Hub to runner | `ack` | The copy holds this thread through this `seq` |
| Runner to hub | `state` | The state of a thread, with the `seq` that it belongs to |
| Hub to runner | `watch` | An app watches this thread now, or no app does |
| Runner to hub | `delta`, `snapshot` | The live frames of a watched thread |
| Hub to runner | `command` | A command from the mailbox |
| Runner to hub | `receipt` | The receipt of a command |
| Runner to hub | `gone` | The owner deleted this thread |
| Both | `ping`, `pong` | The line is alive |

The rules of the copy:

- The hub stores an entry only when its `seq` is one more than the last `seq` of the copy and the log id is the same. Else it sends `want` again.
- An entry that the copy holds already is ignored when it is equal. When it differs, or when the log id differs, the hub drops the copy of that thread and takes the log from 1.
- The hub accepts entries only for a thread whose owner is the runner of the line.
- The copy runs in the background. A turn never waits for the hub.
- After a drop, the runner connects again and sends `index`. The hub asks for what it does not have. Nothing else is needed, because of rule 5.
- After a connect, the runner sends entries only from a `seq` that a `want` or an `ack` names. The hub keeps at most one open `want` for each thread.
- A side that hears nothing for some time closes the line. The time is a part of the build of the hub copy. No data for a number exists today.

These rules are pure functions in `chat/protocol`, and one contract test proves them for each side, as `runner-contract.ts` does for the two runners of today.

### 5.8 The list of threads

- Each source gives its threads as summaries: `GET /v1/threads`, a page of JSON, and `GET /v1/threads/events`, an SSE stream of the summaries that change, with a cursor of its own.
- The frames of `GET /v1/threads/events`, each with `event:` the same as the `type` of its data:
  - `thread`: `{ type, summary }`, with the cursor of the change as `id:`. It gives a new thread or a change of a thread.
  - `thread.gone`: `{ type, thread }`, with a cursor as `id:`. The owner deleted the thread. A delete sends no other summary of the thread before it.
  - `live`: `{ type }`, no `id:`. The list after the cursor is complete, and each frame after it is live.
  - `reset`: `{ type }`, no `id:`. The cursor is not one of this source (for a runner, one of an earlier start). The app drops its list, and the whole list follows.
  - `info`: `{ type }`, no `id:`. What `GET /v1/info` says changed (a runner sends it when its GitHub sign-in changes, tools for threads spec 5.9). The app reads `GET /v1/info` again. It is not a change of the list, so a reader that connects later gets no `info` frame: it reads the info first. An app of today skips it (rule 7).
- With no cursor, the stream gives each thread, then `live`. With a cursor (`after=` or `Last-Event-ID`), it gives the changes after it, then `live`.
- A summary holds the id, the runner, the title, the state name, a "needs you" mark, the place, the provider, the model, the parent, the times of the first and the last entry, the last `seq`, the archived mark and, from the watch of a runner, the pull requests of the thread.
- The hub adds whether the line of the owner is open, and how many commands wait in the mailbox.
- The schema is `threadSummarySchema` in `chat/protocol/thread.ts` (the owner's decision 7, 2026-12-20). Its fields: `id`, `runner`, `title` (optional: a runner gives the first line of the first `user.message` when the log holds no title, and leaves it out when that line has no words), `state` (the state names of section 5.3), `needsYou`, `place`, `provider`, `model`, `parent` (optional), `firstAt` and `lastAt` (the `at` of the first and the last entry, null for a log with no entry), `seq` (0 for a log with no entry) and `archived`. The hub adds `owner` (the same object as in the state of section 5.3, with `open`) and `mailboxWaiting` (the count of the commands that wait in the mailbox). A runner leaves the two out.
- `turn` (optional) names the active turn, including one waiting for an answer. It is absent when idle. Stop on a child row sends `turn.cancel` with that summary's `turn`. If a new turn has started, the runner refuses the stale id with `turn_ended` (section 5.5).
- `pullRequests` (optional, tools for threads spec 5.9): the pull requests of the thread, merged and closed ones too, each in the shape of `pullRequestViewSchema` in `chat/protocol/thread.ts`. A view holds `number`, `title`, `state` (`open`, `merged` or `closed`), `checks` (each with `name`, `state` of `passed`, `failed` or `running`, `startedAt` and `endedAt`), `fixer` (`agent` or null), `tries`, `triesLimit` (or null), and the optional `mergeWhenGreen`, `mergeWhenGreenBy` (`github` or `runner`: who merges when the checks pass), `url`, `draft`, `repository`, `autoFix`, `merge` (`clean`, `blocked`, `conflicts` or `unknown`: whether GitHub lets it merge now), `review` (`approved`, `changes_requested`, `required`, or null when the repository asks for none) and `head` (the head commit that the watch read). A runner with no watch, or with no GitHub sign-in, leaves `pullRequests` out. The `index` frame of section 5.7 carries the same summary.
  - As with a new field (rule 7), an unfamiliar string in a value list must never cost a reader a thread, a list page or an `index` frame. Read it as `unknown` for a required field (pull request state, check state or `fixer`) and as absent for an optional field (`mergeWhenGreenBy`, `merge` or `review`). Keep an explicit null where allowed.
  - A reader accepts any string for `head` in the view. The `pr.merge` command still requires a full commit id when it supplies `head`.
- An app with two sources joins the two lists by the thread id. For a thread of its own runner it shows the runner, not the copy.
- A seen mark is the `seq` that the owner has seen. It only grows. Each source stores it (`PUT /v1/threads/:thread/seen`), and the larger number wins. It is not in the log, and the two sources do not send it to each other. An app that reads two sources takes the larger one.

### 5.9 Attachments

An event keeps a reference to a file, never its bytes, as today. An app uploads the bytes to the source that it talks to (`POST /v1/attachments`) and reads them there (`GET /v1/attachments/:id`). The spec of the hub copy says which bytes the runner sends to the hub.

### 5.10 The version and the check at run time

- The protocol has one whole number as its version. The first is 1.
- `GET /v1/info` gives the kind of the source (a runner or the hub), its id and its name, and the lowest and the highest version that it speaks.
- A runner adds an optional `github`, its GitHub sign-in (tools for threads spec 5.9): `signed_in`, `signed_out`, or `missing` (the runner finds no `gh` in the `PATH` of the owner's shell). Any text passes the schema, so a later runner can add a value. A reader treats a value that it does not know, and a missing field, as "not known" (`githubSignInOf` in `chat/protocol/version.ts`).
- An app sends its version with each request, in the header `Protocol-Version: <n>` (the owner's decision 8, 2026-12-20). A request with no header counts as version 1. A source that does not speak it answers with an error that says "update the app" or "update the server". A value that is not a whole number above 0 is refused too. `readRequestVersion` in `chat/protocol/version.ts` reads the header and gives the version or the refusal, so the runner and the hub give the same words. The runner and the hub do the same in `hello` and `welcome`.
- A change that breaks rule 7 takes the next version number. How long a source speaks the version before it is a part of the spec of the phone app. A build from a store works for 90 days.
- The schemas are zod 4 schemas in `chat/protocol`. The types of the new messages come from their schemas. Each type that exists gets a schema, and the type checker proves that the two are equal.
- A part checks a message where the message enters it:

  | Message | Where it is checked |
  |---|---|
  | A command | The runner, and the hub before the mailbox |
  | A frame of the runner line | The side that gets it |
  | An entry in a stream | The client. An entry of an unknown type passes as unknown |
  | A delta | The client, by its type name only |

- A folder of fixtures holds valid and invalid messages as JSON lines. One test runs each of them through the schemas. A client in another language can use the same files.
- The build measures the cost of the check on a replay of 5,000 entries and reports it. No budget is set before that number exists.

### 5.11 The paths

Each source serves the same paths. An app has one client code and a base URL for each source.

| Method and path | What it does | Runner | Hub |
|---|---|---|---|
| `GET /v1/info` | The kind, the id and the versions | Yes | Yes |
| `GET /v1/threads` | A page of summaries | Yes | Yes |
| `GET /v1/threads/events` | The summaries that change | Yes | Yes |
| `GET /v1/threads/:thread/events` | The stream of a thread | Yes | Yes, from the copy |
| `GET /v1/threads/:thread/history` | A page of older entries | Yes | Yes, from the copy |
| `POST /v1/threads/:thread/commands` | A command | Answers with the receipt | Answers with `waiting` |
| `DELETE /v1/threads/:thread/mailbox/:command` | Takes a waiting command back | No | Yes |
| `PUT /v1/threads/:thread/seen` | The seen mark | Yes | Yes |
| `POST /v1/attachments`, `GET /v1/attachments/:id` | The bytes of a file | Yes | Yes |
| `GET /v1/runner/line` | The line of a runner | No | Yes |
| `GET /v1/settings`, `PATCH /v1/settings` | The settings of the runner | Yes (tools for threads issue 07) | No |

- `GET /v1/settings` answers `{ autoFix }`, a boolean: auto-fix is on for each pull request that the runner links from then on (default false). `PATCH /v1/settings` takes a part of it, and a field that the body leaves out keeps its value. Each later field is optional (rule 7). The schemas are `runnerSettingsSchema` and `runnerSettingsPatchSchema` in `chat/protocol/settings.ts`.

- `GET /v1/threads` answers `{ threads, next }`. `threads` is the page of summaries, and `next` is the cursor of the next page, or null on the last page. An app reads pages until `next` is null. A runner gives all its threads on one page today.
- An error answers with a 4xx or 5xx status and the body `{ code, message }`, the shape of `refusalSchema` in `chat/protocol/commands.ts`. `code` is for a program and `message` is a sentence for the owner. The list of codes only grows (rule 7):

  | Code | Status | When |
  |---|---|---|
  | `version_app`, `version_server`, `version_header` | 400 | The `Protocol-Version` check of section 5.10 refuses the request |
  | `path_unknown` | 404 | No such path |
  | `thread_unknown` | 404 | The source holds no such thread |
  | `cursor_invalid` | 400 | The cursor is not a cursor of a log |
  | `body_invalid` | 400 | The body of a command is not JSON |
  | `thread_mismatch` | 400 | The thread of the body is not the thread of the path |
  | `command_invalid` | 400 | The body does not pass `commandSchema` |
  | `host_stopped` | 503 | The thread stopped after a failure. It opens again from the store at once, or at the next start of the runner after a failed restart check. A client sends the command again |
  | `runner_failed` | 500 | The runner failed to do the command |

- A client reads `code` before it treats a 4xx answer of a stream as "the thread is gone". A version error is a 400 too.
- A command that the runner refuses is no error: the answer is 200 with a receipt in the state `refused` (section 5.5).

The paths of the host runs of today stay as they are. The sign-in spec says what each request carries.

## 6. The owner's decisions

Decided in reviews on 2026-12-19:

1. The runner owns its threads, and the hub has a copy (decision 0007).
2. The wire is plain events over HTTP and SSE, with a cursor (decision 0011).
3. The hub has a mailbox, and the runner has the queue. This replaces an older line, "the queue lives on the hub".
4. The order of the build is "Mac first". This build has one test from the later steps: a second reader copies a log, and a mailbox feeds it.
5. The wire is frozen while the specs are built. Work on the chat UI goes on. A change to `chat/protocol` goes through this spec.
6. The host runner moves to rule 1 last, in a spec of its own. Until then the hub serves the host runs of today through the session seam, as now.

Decided in the review of the runner issues on 2026-12-20:

7. The summary of a thread gets its schema, `threadSummarySchema`, with the fields of section 5.8, in a protocol change of its own (decision 5). A field can be added later (rule 7), but a wrong field cannot be taken back.
8. An app sends its version in the header `Protocol-Version: <n>`. A request with no header counts as version 1 (section 5.10).

The wire option that the owner picked in the architecture review says, in its own words: "Typed events. An app reads a stream (SSE) and sends commands with HTTP POST. A runner holds one WebSocket. Add runtime schemas and a version number." The same review says: "A command carries an id, so a retry does not run twice." So the runtime schemas, the version number and the rule of one effect are part of the pick, not of this draft alone. The text of the pick also names a WebSocket for the line of the runner (question 7.1).

## 7. Open questions

Each one has a recommendation.

1. **The line of the runner: one WebSocket, or HTTP requests with an SSE stream?** The text of decision 0011 says that a runner holds one line that it opens. The review named a WebSocket. A WebSocket carries the live deltas in both directions on one connection. Its known flaw is a socket that died in sleep and gives no close event, and a Mac sleeps. Recommendation: a WebSocket, with `ping` and `pong`, because rule 5 makes a dead line cost only one new connection. No measurement exists for either choice.
2. **Does a waiting command expire?** A message that waits three days for a Mac then starts work with no warning. Recommendation: no expiry in the first build. The app shows each waiting command and lets the owner take it back. No data.
3. **When is the tail read built?** Recommendation: the protocol has it from version 1, and the client part is in this build. The source part is in the build of each source.
4. **The size limit of an entry.** A limit keeps a batch and a frame small. Recommendation: the build measures the largest event of the recordings that exist, then sets the limit. An output over the limit is cut, with a mark. No data for a number today.
5. **The seen mark outside the log.** Recommendation: yes, as section 5.8 says. A mark in the log would need a command for each view, and it would wait in the mailbox while the Mac sleeps.
6. **A question from the agent to the owner.** Claude, Codex and ACP each have one. Decided on 2026-12-21, in the build of the first Mac app: an event `question`, closed by an event `question.update`, and a command `question.answer` (sections 5.2 and 5.5). They follow `approval`, `approval.update` and `approval.answer`, and fit rule 7. The question has the shape of the AskUserQuestion input of the Agent SDK, so the Claude driver passes it on with no map. A skip is the answer `skip`, not a command of its own, so one command id covers each way to close the card. The Claude driver gives a skip to the agent as a denied call with a message that says that the owner skipped the question. A reply `{ skipped: true }` skips one question of the card, and the agent gets a sentence that says so for that question. The Agent SDK also documents an `unanswered` annotation behind the capability `ask_user_question_unanswered_v1`, and a later driver change may use it. The schema does not hold `header` to 12 characters: the agent is told the limit, but Claude Code does not check it, so a reader cuts a longer header.

## 8. Waves

No time is given: no measured base exists for one.

The owner's review of this spec is open. So the issue files cover only the parts that no open question in section 7 changes. Each part below rests on a pick of the owner (section 6), not on this draft alone.

| Issue | What it builds | Why no open question changes it |
|---|---|---|
| [01](issues/01-schemas-and-version.md) | The version, the info type, a schema for each event and frame that exists | The pick names runtime schemas and a version |
| [02](issues/02-commands-and-receipts.md) | The commands and the receipt, with the rule of one effect as a pure function | The pick names a command id and one effect |
| [03](issues/03-entries-and-thread-events.md) | The entry, `thread.start`, `thread.update`, the state fields of the hub, the approval options | Rule 1 and the copy of decision 0007 |
| [04](issues/04-mailbox-states.md) | The mailbox states as a pure function | The mailbox of decision 0007 |
| [05](issues/05-copy-rules.md) | The frames of the line of the runner and the rules of the copy as pure functions, with the contract test that uses no socket | Decision 0007, and section 6 item 4. The rules are the same over a WebSocket or over HTTP |
| [06](issues/06-fixtures-and-measures.md) | The fixtures, the skip of an unknown event, the measurement of the check on 5,000 entries and of the largest event | A measurement holds under each answer of question 7.4 |

These parts wait for the owner's answers:

| Part | It waits for |
|---|---|
| The `gap` frame, the tail read and the history pages | Question 7.3 |
| The size limit of an entry | Question 7.4. Issue 06 gives the data |
| The seen mark and its path | Question 7.5 |
| The `notes` field of `user.message` | The notes spec |
| The client: the seven functions send commands, the mailbox states of a sent message | The owner's approval of this spec. It changes how the run page sends |

| Wave | Issues |
|---|---|
| 1 | Issue 01: the version, `GET /v1/info` as a type, and a schema for each event and frame that exists. Issue 02: the commands and the receipt, with the rule of one effect as a pure function |
| 2 | Issue 03: the entry, the thread events and the state fields. Issue 04: the mailbox states as a pure function |
| 3 | Issue 05: the rules of the copy as pure functions, with the contract test that uses no socket |
| 4 | Issue 06: the fixtures, and the measurement of the check on 5,000 entries |
| Later | The client: the seven functions send commands, the `gap` frame and the history pages, the mailbox states of a sent message. It waits on the questions in the table above |

## 9. Done when

1. Each recording under `tests/fixtures/sdk` maps to events that pass the schemas.
2. Each fixture of the new folder passes or fails as its name says.
3. The contract test copies a log of at least three turns to a second reader in batches, with a drop in the middle and a command from the mailbox, and the copy equals the log.
4. The same command two times gives one effect and the same receipt. The same id with another body is refused.
5. A reader of version 1 keeps and skips an event type that it does not know, and its cursor moves on.
6. The run page shows a host run as before. The browser tests pass with no change to a test.
7. `bun preflight` passes.

## 10. Out of scope

- The runner, its log on disk and its drivers: the runner spec.
- The copy in Postgres, the routes of the hub and push: the spec of the hub copy.
- The sign-in of a device and the pairing of a runner: the sign-in spec.
- The shape of a note: the notes spec.
- Child threads and the tools for threads: the spec of those tools. `thread.start` only names a parent.
- A move of a thread to another runner.
- A restore of a log from its copy, after a runner lost its disk.
- The snooze and the pin of a thread: the screens decide them.
- The limits of a subscription: the spec of the drivers.
