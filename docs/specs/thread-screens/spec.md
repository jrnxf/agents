# Spec: the screens of a thread

Status: a draft. The owner's review of it is open. Section 6 holds the decisions that are made. Section 7 holds the questions that are open. Each question has a recommendation, and the text of this spec already follows it. The parts that hold under every open option are built from the issue files in `issues/`. Each issue file names its pull request when it lands.
Date: 2026-12-20.

This spec covers everything inside one thread, on the desktop and on the phone. It builds on [the thread protocol](../thread-protocol/spec.md) and [the runner](../runner/spec.md). The window, the sidebar, the Workspace list and the workspace bar belong to the spec of the desktop shell (`docs/specs/desktop-shell/spec.md`). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Round 12 of the mocks settled the look of the app (decision record in section 6). Decision [0014](../../decisions/0014-thread-system-plan.md), item 5, froze the wire and left the screens free. This spec turns the round 12 thread screens into parts that an agent can build: what each part shows, where its data comes from on the wire, and what the wire does not carry yet.

The spec is a success when all of these are true:

1. A thread of the runner shows in the thread view: its turns, a fold for the steps of each finished turn, the live step of a running turn, and an answer whose lead looks different from its body.
2. The owner can send a message, steer a running turn, change the mode and the model, attach a file, and answer an approval in place, all through commands of the protocol.
3. One pure function gives the owner label of a thread ("Needs you", "Agent fixing", "Waiting for CI", "Ready for you" and the rest). The thread panel and the phone read it.
4. The owner can start a thread: pick a repository, pass the trust step in a new folder, and get the mode that the repository sets.
5. The phone shows the home list and the thread screen of round 12, on the installed web app (decision [0009](../../decisions/0009-the-phone-app.md)).
6. Each part of a screen maps to an event, a frame or a command of the protocol, or it is in the list of gaps (section 5.14).

## 2. Facts

### 2.1 The code and the wire

| Fact | Where |
|---|---|
| The chat parts take the state of the chat client as props. A host gives one `SessionSource` | Decision [0005](../../decisions/0005-chat-registry-items.md), `chat/protocol/session.ts` |
| The run view already folds the work of a finished reply into one line: "Worked for 11s · 5 steps". Live, it shows "Working for 3s" and what the run does now | `web/src/components/chat/agent-message.tsx` (`WorkHeader`) |
| The work time of a reply leaves out the waits for the owner | `web/src/components/chat/work-time.ts`, `chat/client/turns.ts` |
| The client groups steps into model turns and tool calls, with no React and no DOM | `chat/client/turns.ts`, `chat/client/outline.ts` |
| The client knows the `TodoWrite` tool of Claude as a task step | `chat/client/outline.ts` |
| An approval card exists. The `approval` event holds the question, the effect, the fields, a body, the pull request of a `pr.open` card, the size of the changes, and an optional list of options | `web/src/components/chat/approval-card.tsx`, `chat/protocol/events.ts` (`ApprovalEvent`) |
| A composer and a queue list exist for the run page | `web/src/components/chat/composer.tsx`, `web/src/components/chat/composer-queue.tsx` |
| The `session` frame gives the state name, what the thread can do now (`can`), its options and its queue | `chat/protocol/session.ts` (`SessionInfo`) |
| `can.send.whileBusy` is `none`, `queue` or `steer`, and `can.send.interrupt` says if a message can cut the turn. `can.attachments` gives the kinds and the size limit | `chat/protocol/session.ts` (`Capabilities`) |
| An option has an id, a label, a value and its choices. `option.set` changes it. The runner writes `thread.update` for it | `chat/protocol/session.ts` (`SessionOption`), runner spec section 5.4 |
| `thread.start` holds the title, the runner, the place (repository, branch, folder), the provider, the model, the permission mode and the parent. `thread.update` holds the fields that changed | `chat/protocol/schema.ts` |
| The permission mode is a free string on the wire. A driver lists the modes of its provider and its default | `chat/protocol/schema.ts`, runner spec section 5.3 |
| `step.usage` gives the tokens of one step: input, output, cache read and cache creation | `chat/protocol/events.ts` (`StepUsageEvent`) |
| The `check` event is a check run of the host sandbox, from `check.run` or the gate of `pr.open`. No event carries the checks of GitHub or the state of a pull request | `chat/protocol/events.ts` (`CheckEvent`) |
| A turn cut by a restart of the runner ends with a `result` of status `error` and terminal reason `runner_restart`. Its subtype says why: `runner_restart_resume`, `_cancel`, `_approval`, `_limit`, `_setting` or `_no_session` | Runner spec section 5.5, `runner/restart/` (PR 438) |
| The hub serves the state of a thread with `mailbox`: each command for the thread that waits on the hub, was sent, or was refused | `chat/protocol/thread.ts` (`threadStateSchema`), `chat/protocol/mailbox.ts` |
| A summary of a thread holds the id, the runner, the title, the state name, a "needs you" mark, the place, the provider, the model, the parent, the times of the first and the last entry, the last `seq` and the archived mark | Protocol spec section 5.8. No schema exists for it yet |
| An SDK session of Claude shows no trust dialog, so the hooks and the MCP servers of a repository run on its first turn. The runner does not close this gap: this spec adds the trust step | Runner spec sections 2 and 5.3 |
| The web app installs to the Home Screen. Until the Expo app exists, the phone shows the web UI | Decision 0009 |

### 2.2 The products

The owner's rule for a choice of product behavior: do what most comparable products do. The behavior of the agents app of today is not a reason. The facts below were read on 2026-12-20. Section 6.3 uses them.

| Product | Fact | Source |
|---|---|---|
| Claude Code | `Ctrl+T` shows or hides the to-do checklist of Claude "in the status area", by the prompt. The list shows up to five tasks at a time | [Interactive mode](https://code.claude.com/docs/en/interactive-mode) |
| Claude desktop | The Code tab has a side panel with a "Plan" pane and a "Background tasks" pane | [Desktop](https://code.claude.com/docs/en/desktop) |
| Cursor | The agent shows its to-do list "in chat" (changelog 1.2). The docs do not say where in the chat | [Changelog 1.2](https://cursor.com/changelog/1-2) |
| Claude Code | It shows a trust dialog when it starts in a folder that the owner has not trusted. The trust is kept for each folder. A `-p` session, as an SDK session, shows no dialog | [Security](https://code.claude.com/docs/en/security) |
| VS Code | Trust is kept for each folder. The owner can trust a parent folder, which trusts each folder inside it | [Workspace trust](https://code.visualstudio.com/docs/editing/workspaces/workspace-trust) |
| Codex CLI | Codex can start read-only until the owner trusts the folder | [Approvals and security](https://developers.openai.com/codex/agent-approvals-security.md) |
| Claude Code in VS Code | After a reload cut a step in the last hour, Claude continues that step by default (`continueAfterReload`) | [VS Code guide](https://code.claude.com/docs/en/vs-code-guide.md) |
| Claude | The limit warnings are "Approaching session limit", "Approaching weekly limit" and "5-hour limit reached - resets [time]". The usage is in Settings > Usage | [Error messages](https://support.claude.com/en/articles/12466728), [Usage](https://support.claude.com/en/articles/11647753) |
| ChatGPT | The usage is in Settings > Usage. A pop-up shows at the weekly cap | [GPT-5.5 in ChatGPT](https://help.openai.com/en/articles/11909943-gpt-5-5-in-chatgpt) |
| Claude desktop | A usage ring sits under the prompt box. A click shows the use of the plan | [Desktop](https://code.claude.com/docs/en/desktop) |
| Codex app | A review pane shows what changed, takes a note on a line, and stages or reverts | [Code review](https://learn.chatgpt.com/docs/code-review.md?surface=app) |
| Claude desktop | A diff view shows the changes file by file before a pull request. The "Changes" card opens it | [Desktop](https://code.claude.com/docs/en/desktop) |
| Claude Code in VS Code | "Review Session Changes" opens a read-only diff tab | [VS Code guide](https://code.claude.com/docs/en/vs-code-guide.md) |
| GitHub Desktop | The app shows the diff of each change before a commit | [Committing and reviewing changes](https://docs.github.com/en/desktop/making-changes-in-a-branch/committing-and-reviewing-changes-to-your-project-in-github-desktop) |
| Claude desktop | The mode selector sits in the row under the prompt box | [Desktop](https://code.claude.com/docs/en/desktop) |
| Claude Code in VS Code | The name of the mode is at the bottom of the prompt box. A click picks another mode | [VS Code guide](https://code.claude.com/docs/en/vs-code-guide.md) |
| Claude Agent SDK | `AskUserQuestion` gives 2 to 4 options for each question. The host app adds an "Other" choice that takes text | [User input](https://code.claude.com/docs/en/agent-sdk/user-input) |

No primary source was found for these: the place of the plan in Codex; the "Continue generating" of ChatGPT and the retry of the Claude apps; where the phone apps of Claude, ChatGPT and Codex show a limit; the review of Cursor; the mode pick of Cursor and the Codex app. The docs of Cursor now redirect to another domain, so its facts above come from its changelog only.

## 3. Terms

The terms of the protocol spec (section 3) and the runner spec (section 3) hold. This spec adds:

| Term | Meaning |
|---|---|
| Thread view | The main area of the desktop window for one thread: the top bar, the conversation, the composer and the thread panel |
| Conversation | The turns of a thread, from the first to the last, in one column |
| Turn | One message of the owner and the work of the agent on it, up to its `result` |
| Fold | The one line that holds the steps of a finished turn: "Worked 3m 40s · 9 steps" |
| Live step | The one step that a running turn does now, with a spinner and its time |
| Answer | The text that ends a turn. Its first paragraph is the lead. The rest is the body |
| Card | A block in the conversation that asks the owner for an answer: an approval card or a question card |
| Agent's plan | The todo list that the agent keeps for itself, from its own tool calls |
| Thread panel | The right column of the thread view: pull requests, changes, child threads and details |
| Owner label | Who owns the next step of a thread, in a few words: "Needs you", "Agent fixing", "Waiting for CI", "Ready for you" |
| Delivery line | The line under a message that another device sent, which says where the message is |
| Trust step | The check before the first thread in a folder that the runner has not run in |
| Home list | The first screen of the phone: the threads in three groups |

## 4. Rules

1. **The wire is frozen.** The screens use only the events, frames and commands of the protocol and the runner. A part that needs more data is a gap (section 5.14). This spec changes no wire spec.
2. **Base UI for each primitive.** No Radix. The chat parts stay registry items that take props (decision 0005).
3. **No "Loading..." text.** A part that loads shows a skeleton in the shape of the final part, with no layout shift.
4. **Time text has no space.** An age or a length is `12s`, `18m`, `3m 40s`, `2d`.
5. **One rule for the owner label.** One pure function in `chat/client` gives it. Each screen reads it, so the thread panel, the phone rows and the rows of the shell never disagree.
6. **The stream is the truth.** A part changes when an event or a frame says so, not when the owner clicks. A click sends a command, and a pending part shows until the stream answers (protocol rule 3).
7. **One UI for now.** The desktop and the phone are the same web UI. The phone screens are layouts of the same parts at phone width (decisions [0008](../../decisions/0008-two-uis-on-one-core.md) and 0009).
8. **The look of round 12.** The Graphite look, conversation classic, plain. No turn map and no live dock.

## 5. Design

### 5.1 The parts

```text
┌ top bar: repo mark · title ······ agent · place · state · panel toggle ┐
├──────────────────────────────────────────────┬─────────────────────────┤
│ conversation                                  │ thread panel            │
│  ┌ you: the message ┐                         │  Pull requests (n)      │
│  ▸ Worked 3m 40s · 9 steps                    │   one open card         │
│  The lead of the answer.                      │   rows, merged folded   │
│  The body of the answer.                      │  Changes  +n −n  Review │
│  ┌ approval or question card ┐                │  Child threads (n)      │
│  ┌ Agent's plan · 3 of 7 ┐                    │  Details                │
│  composer: message · + · mode · model · send  │   runs on, branch,      │
│                                               │   model, spent, context │
└──────────────────────────────────────────────┴─────────────────────────┘
```

The phone has two screens of its own (section 5.12): the home list and the thread screen. The thread screen holds the conversation and the composer. It has no thread panel.

### 5.2 The top bar

From left to right, as round 12 shows it:

- The repository mark and the title of the thread. The title comes from `thread.start` and `thread.update`.
- The agent pill, for a thread that an agent started. It opens the page of the agent in the Workspace list (shell spec).
- The place pill: "This Mac · worktree" or "Host · sandbox". It names the runner of the thread.
- The state pill: "Working 4m" with a spinner, "Approval" or "Question" in the attention color, else the last state word ("Ready to merge", "Merged", "Done").
- The toggle of the thread panel.

### 5.3 The conversation

Classic: one column, the newest turn at the bottom. A thread opens scrolled to its end. The scroll stays at the end while the owner is there, and stays put when the owner scrolled up.

**A turn** has these parts, in order:

1. **The message of the owner**, in a bubble: its text, its attachments and its notes (the notes spec gives the shape of a note).
2. **The delivery line**, when another device sent the message (section 5.10).
3. **The steps.**
   - A finished turn folds its steps into one line: "Worked 3m 40s · 9 steps". The time is the work time of the turn, with the waits for the owner left out, as `work-time.ts` counts it today. When the turn started child threads, the line adds "· 1 child thread". A click opens the steps in place. Round 12 uses "Worked 3m 40s", with no "for". The run view of today says "Worked for 11s": the build drops "for".
   - A running turn shows its live step: a spinner, the verb and the argument ("Run `bun test split-timer`"), and the time of the step. The live step comes from the open tool step and its deltas. When no tool runs, the step is the open text or thinking block. A running turn has no fold until it ends.
4. **The answer.** The lead is the first paragraph of the last text step of the turn. It is in the strong text style. The body is the rest, in the normal style. Decision [0013](../../decisions/0013-product-scope.md) lists "a final answer that looks different from the steps" on the test list for the phone. The answer stays outside the fold.
5. **A card**, when the turn waits for the owner (section 5.4).

**System lines.** Some lines in the conversation are not turns:

- "You approved `pr.open`. It runs now." and "You denied this step. The run ended." after the answer to a card.
- The line of a cut turn, with its action (section 5.9).
- The line "You stopped the fix of #214." after the owner stops a fix.

### 5.4 Approval and question cards

A card shows at the end of the conversation while its turn waits. It answers in place: the owner does not open a dialog.

**The approval card** (round 12: "Wants to run `pr.open`"):

- The head: a shield mark and "Wants to run" with the tool name.
- The body: the `question` and the `effect` of the `approval` event, its fields, and for a `pr.open` card the pull request and the size of the changes.
- The answers: with no `options`, "Approve" (primary) and "Deny". With `options`, one button for each option, in the order of the list. The first `allow_once` option is primary.
- A note field opens from the card. The note goes with the answer.
- A click sends `approval.answer` with the id of the approval. The buttons show as pending until `approval.update` comes. Then the card becomes a system line.
- An `approval.update` in the state `cancelled` turns the card into the line "The turn ended before you answered."

**The question card** (round 12: "Question" with "Run it now" and "Wait for tonight"):

- The head: a question mark and "Question".
- The body: the question of the agent.
- The answers: one button for each choice the agent gave, and a text field for an answer of the owner's own.
- The wire has no question event yet (protocol question 7.6, a part of the drivers spec). Until it lands, the card is built as a part that takes props, and no stream fills it. Section 5.14 lists the gap.

The owner can also answer a card from the phone home list and from the rows of the shell. The same command answers it. The card in the thread follows the stream, so it changes on every device.

### 5.5 The agent's plan

The agent's plan is the todo list that the agent keeps for itself. Round 12 keeps it in the thread, with the label "Agent's plan", and gives it no column of its own (Codex's view, section 6.1).

- The source is the last `TodoWrite` call of the thread (`tool.input` with its `todos`). The drivers spec maps the plan of Codex to the same view.
- The plan is pinned above the composer as one folded line: "Agent's plan · 3 of 7", with the item that runs now. A click opens the list in place: each item with its state (done, running, waiting).
- The plan hides when the thread has no plan, and when each item is done and the turn ended.
- The steps of the turn still show each `TodoWrite` call as a step in the fold.

Question 7.5 holds the place of the plan.

### 5.6 The composer

Round 12: a text field, then one row of controls under it.

- **The field.** The placeholder: "Message, or select text in an answer to add a note". Enter sends. Shift and Enter make a new line. The draft stays when the owner leaves the thread and comes back.
- **The plus button.** It attaches a file or an image. It shows only when `can.attachments` is set, and it checks the kinds and the size limit there. The file goes up with `POST /v1/attachments`, and the draft holds its reference.
- **The mode pick** ("Ask" with a shield in round 12). It lists the modes that the driver of the thread gives, with their names from the driver. The runner adds no mode of its own (runner rule 5). A change sends `option.set`. The pick shows the new mode when `thread.update` comes.
- **The model pick** ("Opus 5.5 · High"). It lists the models and the efforts from the options of the `session` frame. A change sends `option.set`.
- **The send button.** It sends `message.send` with a draft id that the app makes.

**While a turn runs**, the composer follows `can.send`:

- `whileBusy` is `queue`: the message goes to the queue. The queue list sits above the field, each message with a remove button (`queue.remove`).
- `whileBusy` is `steer`: the message goes into the live turn (`how: "steer"`).
- `interrupt` is true: a second action, "Send now", cuts the turn and sends (`how: "interrupt"`).
- The stop button replaces the send button while the field is empty. It sends `turn.cancel` with the id of the turn.

A sent message shows as pending under the conversation until the stream gives it back: as a `user.message` with its draft id, or in the queue. A command that the runner refused shows its reason under the message, with a retry.

### 5.7 The thread panel

The right column. The toggle in the top bar shows or hides it. From top to bottom:

**Pull requests (n).** Round 12 answers "what if there are many PRs in the thread" with a list:

- A head: "Pull requests" with the count, and at its end a short sum: "1 failing · 1 checking · 1 ready".
- One open card: the pull request that needs a step. The order that picks it: a failed check that waits on the owner, then a failed check that the agent fixes, then one that is ready to merge, then one whose checks run. The owner can open another one with a click.
- The open card: the mark, the number and the state ("e2e failed", "Checks run", "Ready"), a link to GitHub, the title, a bar with one cell for each check, a line that sums the checks ("e2e failed · 3 of 4 pass") which opens the list of checks with their times, then who owns it:
  - The agent fixes it: "The agent fixes it now. Try 2 of 3. You can leave it." and a "Stop the fix" button.
  - It waits on the owner: "It waits on you. The agent stopped after 3 tries." and an "Ask to fix #33" button.
  - Its checks run: "Merge when checks pass", which becomes "Merges when checks pass" when set.
  - It is ready: "Merge #421".
- The other open pull requests: one compact row each, with the mark, the number, the title and a short state ("Agent fixing", "Waits on you", "Checks run", "Ready").
- The merged pull requests fold into one row: "2 merged". A click opens them. A thread whose pull requests are all merged shows them open.
- A thread with no pull request shows one quiet card: "No pull request yet", with why ("It opens one when the work is done.", "Waits for your approval to open one.").

**Changes.** A head with the count of lines added and removed, and the Review entry (section 5.11). Then one row for each changed file: the name, a "new" mark for a new file, the folder, and its counts. With no change: "No changes yet."

**Child threads (n).** One row for each child thread: a state mark, the title, the model when it differs, and its age. A click opens the child thread.

**Details.** One row each:

- Runs on: "This Mac · worktree" or "Host · sandbox".
- Branch, or ticket.
- Model: the model and the effort.
- Spent: the cost and the count of steps.
- Context: a bar and "412k / 1m". The bar turns to the warning color at 80% or more. The used count is the input tokens of the last step, with the cache read and the cache creation. Round 12 puts the context use here, and the weekly quota in the workspace bar of the shell (Codex's view, section 6.1).
- Started by: the agent, for a thread that an agent started.

### 5.8 The owner label

The owner label says who owns the next step of a thread. Codex named "a failed check that the agent is already fixing, against a failed check that waits on the owner" as the most valuable split (section 6.1). Round 12 builds it in `nextOf`.

One pure function, `ownerOf(thread)`, in `chat/client`. Its input: the state of the thread, its open card, and its open pull requests with their checks and who fixes each failed check. Its output: who (`you`, `agent`, `ci`, `ready` or `none`), the label, one line of text, and the actions. The first case that holds wins:

| Case | Who | Label | Text (round 12) | Actions |
|---|---|---|---|---|
| An approval card is open | you | Needs you | "Approve the push and the pull request" | Approve, Deny |
| A question card is open | you | Needs you | The short form of the question | One per choice |
| The turn failed, and a pull request has a failed check that no agent fixes | you | Needs you | "The agent gave up on #33 after 3 tries" | Ask to fix #33, Open |
| The turn failed | you | Needs you | "The run failed" | Ask to fix |
| The owner denied the last card | none | Stopped | "You denied `pr.open`" | — |
| A turn runs, and the agent fixes a failed check | agent | Agent fixing | "e2e on #214 · try 2 of 3" | Merge #216, when one is ready |
| A turn runs | agent | Agent working | "Nothing for you yet" | Merge #n, when one is ready |
| A pull request has a failed check that no agent fixes | you | Needs you | "test failed on #33" | Ask to fix #33 |
| A pull request is ready to merge | ready | Ready for you | "Checks pass", or "3 PRs open" | Merge #421 |
| A pull request has checks that run | ci | Waiting for CI | "e2e runs on #218 · 2m" | Merge when green |
| Else | none | Done | "Nothing left to do" | — |

- "Ask to fix #33" sends `message.send` with the text "Fix the failed test check on #33." The text names the pull request and the check.
- "Merge #421" and "Merge when green" act on GitHub, not on the thread. They need the pull request tools (section 5.14).
- "Stop the fix" sends `turn.cancel` for the turn of the fix.

The color: the attention color for `you`, a spinner for `agent` and `ci`, a check mark for `ready`, none for `none`. Rule 5 holds: the rows of the shell read the same function.

### 5.9 Resume a cut turn

A turn that a restart of the runner cut ends with a `result` whose terminal reason is `runner_restart`. The conversation shows one system line in its place, by the subtype:

| Subtype | Line | Action |
|---|---|---|
| `runner_restart_resume` | "The runner restarted. The agent goes on from where it stopped." | None: the next turn already runs |
| `runner_restart_cancel` | "The runner restarted after you stopped this turn." | None |
| `runner_restart_approval` | "The runner restarted while this turn waited for you. Send a message to go on." | Resume |
| `runner_restart_limit` | "The runner restarted 3 times in this turn, so it waits for you." | Resume |
| `runner_restart_setting` | "The runner restarted. "Resume a cut turn" is off for this repository." | Resume |
| `runner_restart_no_session` | "The runner restarted before the turn saved its session." | Retry |

- **Resume** sends `message.send` with the text "Go on from where you stopped." It shows as a message of the owner. Question 7.2 holds this pick.
- **Retry** sends `turn.retry`. With no saved session, the runner starts the last message of the owner again.
- A turn of the runner that the runner resumed starts with a `run.start` whose `resumed` is true. The fold of the old turn stays. The new turn shows below the line, with no message of the owner, because the runner writes no `user.message` for the note.
- The setting "Resume a cut turn" and its override for each repository are screens of the shell spec. This spec only names the setting in the line.

### 5.10 The delivery line

Round 12 shows "From your phone · taken by the Mac 14:02" under a message that the phone sent to a thread of the Mac. The line follows the mailbox of the hub (protocol section 5.6):

| Where the command is | Line on the device that sent it |
|---|---|
| In `mailbox` as `waiting` | "Waiting for the Mac" with a clock mark, and "Take back" (`DELETE /v1/threads/:thread/mailbox/:command`) |
| In `queued`, or in the conversation as a `user.message` with its draft id | "Taken by the Mac" and the time |
| In `mailbox` as `refused` | "The Mac refused it: <reason>", with "Remove" |

- The device that sent a command knows its id, so it can show the line.
- The other device cannot tell where a message came from: `user.message` names its command, not its device. So the line "From your phone" on the Mac waits for a gap to close (section 5.14). Until then, the Mac shows no delivery line.
- "The Mac" is the name of the runner of the thread.

### 5.11 The Review entry

Round 11 notes that the review of changes should be a full screen. Round 12 gives it no UI. This spec places only its entry:

- A "Review" button in the head of the Changes section of the thread panel, with an expand mark.
- A click on a file row opens the review at that file.
- Until the full-screen review exists, the button opens the pull request on GitHub, at its files tab. A thread with no pull request hides the button. Question 7.3 holds this pick.
- The full-screen review is later work, in a spec of its own.

### 5.12 The phone

The phone is the web UI at phone width (rule 7). Three of the four phone points of the old page are settled by round 12 (section 6.1).

**How the phone moves.** A push stack with a back button. No tab bar. The home list has a bottom bar with two parts: "Workspace" on the left, with a live mark and the count of agents that run, and a compose button on the right. Workspace opens the Workspace list of the shell spec. Compose opens the new thread screen. Each screen above the home list has a header with a back button.

**The home list.** One header row: "Threads", search, and more. Then three groups, in this order:

1. **Needs you**, with a count. One card for each thread whose owner label is `you`. The card: its kind ("Approval", "Question" or "Check failed") with its mark, the agent and the repository, the age, then the title or the question, then the actions in place: "Approve" and "Open" for an approval, one button for each choice of a question, "Ask to fix #33" and "Open" for a failed check.
2. **Working**, with a count. One row for each thread with a running turn.
3. **Recent.** The other threads that are not archived, newest last entry first.

A row: the place ("Mac" or "Host"), the repository mark and name, the agent, and the state at its end ("4m" with a spinner, "Failed", "Ready to merge"). Then the title. Then, when the thread has a pull request or its owner is the agent, one line: the owner label, and the pull requests ("5 PRs · 2 merged · 1 failing", or "#421 Ready to merge").

The usage limit shows in "Usage" of the Workspace list. It also shows as one line at the top of the home list from 80% of the limit, and in the thread when a limit stops a turn. Question 7.1 holds this pick.

**The thread screen.** A header: back, the title and under it the repository, the place and the live state, then a more menu. Then the conversation, opened at its end. A finished turn folds its steps into "Worked 3m 40s · 9 steps". A running turn shows its live step. Cards answer in place, as on the desktop. Then the composer: a one-line field, the plus button and the send button. The plus button opens a sheet with the attachment, the mode and the model. The phone has no thread panel: the pull requests and the details are in the more menu, as a sheet.

**The new thread screen.** A header: back, "New thread", and under it where it runs. Then the repository chips. Then the composer, with the placeholder "What should the agent do?".

The phone reads the threads of the Mac through the hub. Until the hub copy exists, the phone shows the threads of the hub only (decision 0014, consequences).

### 5.13 The new thread

Round 12 shows the new thread as a page in the main area: "New thread" in the top bar, a short prompt in the middle ("What should the agent do?"), and the composer, with two chips under the field: the repository and where it runs.

- **The repository chip.** A menu of the repositories of the runner, with a search. The last repository that the owner used comes first.
- **The place chip.** "This Mac" or "Host": the runner that will own the thread. The default comes from the repository (a setting of the shell spec), and else from the setting "Where a new thread runs".
- **The mode pick.** The same pick as in the composer of a thread. Its default is the mode that the repository sets (a setting of the shell spec). With no such setting, the pick shows the default mode of the provider, and the app sends no mode, as the runner spec says (section 6, item 1).
- **The model pick.** The same pick as in the composer.
- **Send** sends `thread.create` with a thread id that the app makes, the runner, the place, the provider, the model, the mode and the first message. Then the app opens the new thread. It shows the message as pending until the stream of the thread gives it back.

**The trust step.** Before the first thread in a folder that the runner has not run in, the app shows a dialog:

- The title: "Trust this folder?"
- The body: the path of the folder, and one sentence: "The agent runs the hooks and the MCP servers of this repository on its first turn. Only trust a folder whose code you know."
- The buttons: "Trust and start" (primary) and "Cancel".
- Trust is kept for each folder, on the Mac of the runner. A folder inside a trusted folder is trusted.
- "Cancel" keeps the draft and closes the dialog.
- A thread from the phone can start only in a folder that is trusted. The phone lists the other folders with the line "Trust it on the Mac first". Question 7.4 holds this pick.

The runner keeps no trust mark on the wire. Section 5.14 lists the gap.

### 5.14 The map to the wire

Each part of a screen, with what fills it. "On the wire" means an event, a frame or a command of the protocol or the runner spec. A gap is data that the wire does not carry.

| Part | What fills it | State |
|---|---|---|
| Title, repository, branch, folder | `thread.start`, `thread.update` | On the wire |
| Place pill | `thread.start` (`runner`), and `GET /v1/info` of the source (`kind`, `name`) | On the wire |
| State pill and its time | `session` frame (`state`), `clock` frame, the `at` of the first entry of the turn | On the wire |
| The message of the owner | `user.message` (text, attachments, `draftId`, `command`) | On the wire. Its notes wait on the notes spec |
| The fold, its time and its count | `step.start`, `step.end`, the waits of approvals, the `at` of the entries | On the wire |
| "· 1 child thread" in the fold | The tool call of the turn that started the child | Gap: the tools for threads spec |
| The live step | The open `step.start`, `tool.input`, the `command` and `tool` deltas, `snapshot` | On the wire |
| The answer | `step.end` text of the last text step, else `result.text` | On the wire |
| The approval card | `approval`, `approval.update`, the command `approval.answer` | On the wire |
| The question card | — | Gap: protocol question 7.6, the drivers spec |
| The agent's plan | `tool.input` of `TodoWrite` | On the wire for Claude. Codex waits on the drivers spec |
| Send, steer, send now, stop | `message.send` with `how`, `turn.cancel`, `can.send` | On the wire |
| The queue | `queued` of the `session` frame, `queue.remove` | On the wire |
| Attachments | `can.attachments`, `POST /v1/attachments` | On the wire |
| The mode pick | `options` of the `session` frame, `option.set`, `thread.update` (`permissionMode`) | Gap: the runner spec names no option id for the mode. The screens need the id of the mode, the model and the effort options |
| The model pick | `options` of the `session` frame, `option.set`, `thread.update` (`model`) | On the wire, with the same gap of the ids |
| The cut turn line | `result` (`terminalReason`, `subtype`) | On the wire |
| Resume, retry | `message.send`, `turn.retry` | On the wire |
| The delivery line on the sender | `mailbox` of the state, `user.message` (`draftId`, `command`), the mailbox `DELETE` path | On the wire. The hub copy builds it |
| "From your phone" on the other device | — | Gap: `user.message` names no device |
| Pull requests, their checks, who fixes a check, the try count | — | Gap: the pull request tools of the tools for threads spec. The `check` event covers the host sandbox only |
| Merge, merge when green, ask to fix | `message.send` for "Ask to fix". Merge acts on GitHub | Gap for the two merges: the tools for threads spec |
| Changes: files and counts | — | Gap: no event gives the changes of the worktree |
| The Review entry | The pull request link | Gap: as the pull requests |
| Commits to push | — | Gap: as the changes |
| Child threads | `GET /v1/threads` summaries with `parent` | On the wire |
| Model, effort | `thread.start`, `thread.update`, options | On the wire |
| Spent | `result.totalCostUsd`, the count of steps | On the wire. The cost of a subscription turn waits on the drivers spec |
| Context used | `step.usage` of the last step | On the wire |
| Context window | — | Gap: the drivers spec owns the list of models and their limits |
| The owner label | The open card, the `session` state, the last `result`, and the pull requests | On the wire, except the pull request cases |
| Seen and unseen | `PUT /v1/threads/:thread/seen` | Protocol question 7.5 |
| The home list groups | `GET /v1/threads`, `GET /v1/threads/events` (state, "needs you" mark, last entry time) | On the wire. No schema of a summary exists yet |
| An answer in place on the home list | The open card of the thread, from its stream, with `tail` | Protocol question 7.3. A summary holds no card |
| The usage limit | `rate_limit.sample` | Gap for a thread of the runner: the drivers spec owns the limits of a subscription |
| The repository list of a new thread | — | Gap: a runner lists no repository and no folder |
| The default mode of a repository | A setting of the app | The shell spec owns the setting. It is not on the wire |
| `thread.create` | The command | On the wire |
| The trust step | — | Gap: the runner keeps no trust mark, and no command or path sets one |

The gaps, by the spec that can close them:

| Gap | Spec that can close it |
|---|---|
| The question card | The drivers spec (protocol question 7.6) |
| Pull requests, checks, who fixes, merge | The tools for threads spec |
| The changes of a worktree, commits to push | The tools for threads spec, or the runner |
| The child thread of a turn | The tools for threads spec |
| The context window, the usage limit, the cost of a subscription turn | The drivers spec |
| The option ids of the mode, the model and the effort | The runner spec, or the drivers spec |
| The device of a message | The protocol spec, as an optional field (rule 7) |
| The repository list, the trust mark | The runner spec |
| The tail read, the seen mark | The protocol spec (questions 7.3 and 7.5) |

Each gap is additive under protocol rule 7. Each issue file builds its part on a view model in `chat/client`, so a gap that closes later fills the part with no change to the screen.

### 5.15 The older UI specs

- **[The app shape](../app-shape/spec.md).** Its two-view sidebar and the swap row belong to the shell spec, which says what it keeps. This spec replaces its open question 6.1 (what the new thread page shows) and its rule 5 (the composer of the new thread page waits for a review): section 5.13 is that design. What the app opens on stays with the shell spec.
- **[The Needs you sidebar](../needs-you-sidebar/spec.md).** Its rows, groups and menus belong to the shell spec. Its state words (Answer, Offer, Failed, New host) are for host runs. Where a screen of a thread shows who owns the next step, the owner label of section 5.8 replaces them.
- **The run page of today.** A host run keeps the run page until the host runner moves to the thread protocol (decision 0014, item 4). These screens show the threads of the thread protocol. The parts are the same registry parts, so a host thread moves to these screens with its runner.

## 6. Decisions

### 6.1 Settled by round 12 of the mocks

The owner ended round 12 with Done on 2026-12-20. These picks hold:

1. The Graphite look. Conversation classic. Plain. No turn map and no live dock.
2. The agent's todo list stays in the thread, labelled "Agent's plan". No plan column.
3. The owner label splits "Agent fixing" from "Needs you", with "Waiting for CI" and "Ready for you" beside them.
4. The weekly quota goes in the workspace bar of the shell. The context use goes in the thread panel.
5. Many pull requests: the thread panel lists them as "Pull requests (n)", the actionable one open and the merged ones folded. A row of the shell shows a count line and one chip for each pull request.
6. The review of changes is a full screen. This spec places only its entry (round 11 note).
7. The phone header is one row. Question cards answer in place.
8. The phone moves by a push stack with a back button. No tab bar. A bottom bar holds Workspace and compose.
9. The phone home list is in this order: Needs you, then Working, then Recent.
10. A finished turn folds its steps into "Worked … · N steps". A live turn shows its live step. This holds on the phone too.

Codex's view, which round 12 built, gave its order of the owner's questions as an opinion with no data: who needs me and for what; what changed since I last looked; can I leave the rest running.

### 6.2 From the runner spec

One row of the runner spec (section 8) waits on the screens of a thread. It names three parts. This spec takes them as follows:

| Row of the runner spec | Here |
|---|---|
| The default mode of each repository | The mode pick of a new thread reads it (section 5.13). The setting itself is a screen of the shell spec |
| The trust step before the first thread in a new folder | Section 5.13 |
| The setting screens of the keep-awake and of "resume a cut turn" | The shell spec owns the settings screen. This spec owns the action in the thread (section 5.9) |

### 6.3 Picks under the owner's rule

Each item is a reversible pick of the coordinator. The owner may change it.

1. **The trust step.** A dialog before the first thread in a folder, kept for each folder, with a parent folder that covers the folders inside it (section 5.13). Claude Code, VS Code and Codex CLI each gate a new folder. VS Code lets a parent folder cover its children. The SDK session of the runner shows no dialog, as Claude Code says of a `-p` session, so the app adds it.
2. **The mode pick sits in the composer.** In the row under the field (section 5.6). Claude desktop and Claude Code in VS Code both put it there.
3. **A question card takes a text answer of the owner's own.** Beside the buttons of the choices (section 5.4). The Agent SDK tells a host app to add an "Other" choice that takes text.
4. **The usage limit shows in a Usage page always, and near the prompt only when it is close.** Claude and ChatGPT keep the usage in Settings > Usage, and warn when a limit is close or reached. No primary source says where a phone app shows it. So question 7.1 follows the warnings: a line from 80% and a line when a limit stops a turn.
5. **The review of changes is in the app.** The Codex app, Claude desktop, Claude Code in VS Code and GitHub Desktop each show the diff in the app. Claude desktop opens it from its "Changes" card, as section 5.11 opens it from the Changes section. So the full-screen review is the target. The entry links to GitHub only until it exists (question 7.3).
6. **A cut step goes on, not again.** Claude Code in VS Code continues a step that a reload cut. So "Resume" asks the agent to go on (question 7.2), and does not start the message again.
7. **The agent's plan sits by the composer.** Claude Code shows its checklist in the status area by the prompt. Claude desktop puts a Plan pane in its side panel. Cursor shows the list in the chat. No majority exists. Round 12 keeps the plan in the thread with no column of its own, so the pick is the place of Claude Code (question 7.5).

## 7. Open questions

Each one has a recommendation, and the text of the spec follows it. The same questions are on the owner's question page for this build.

1. **Where does the usage limit show on the phone?** Options: (a) only in "Usage" of the Workspace list; (b) a meter in the Workspace button of the bottom bar, always; (c) a line at the top of the home list, always; (d) "Usage" always, plus a line at the top of the home list from 80% of the limit, plus a line in the thread when a limit stops a turn. Recommendation: (d). Claude and ChatGPT keep the usage in Settings > Usage, and Claude warns when a limit is close and when it is reached. Codex's view says the quota shows in a row only when it is about to stop the run. No primary source says where a phone app shows it.
2. **What does "Resume" send for a cut turn that waits?** Options: (a) `message.send` with the text "Go on from where you stopped.", shown as a message of the owner; (b) `turn.retry`, which starts the last message of the owner again; (c) no button: the owner types a message. Recommendation: (a). It needs no change to the wire, and the agent gets the same note that the runner gives on a resume by itself. (b) can do the work of the turn two times. Claude Code in VS Code continues a cut step, and does not start it again.
3. **What does the Review entry open before the full-screen review exists?** Options: (a) the files tab of the pull request on GitHub, and no button with no pull request; (b) the panel grows over the conversation into a diff of each file, as the round 12 prototype does; (c) no button until the full-screen review exists. Recommendation: (a). The Codex app, Claude desktop and GitHub Desktop each review in the app, so the full-screen review is the target. Until it exists, (a) needs no data that the wire lacks, and the full-screen review replaces it with no wasted build. (b) needs the changes of the worktree, which is a gap.
4. **Can the phone start a thread in a folder that the Mac does not trust yet?** Options: (a) no: the phone lists such a folder with "Trust it on the Mac first"; (b) yes: the phone shows the trust step itself; (c) yes: the thread waits on the Mac until the owner trusts the folder there. Recommendation: (a). The trust step asks the owner to know the code of the folder, which is a check made where the files are. Claude Code shows its trust dialog when it starts in the folder, on that machine.
5. **Where does the agent's plan sit?** Options: (a) pinned above the composer, folded to one line; (b) inline in the turn, at each change of the plan; (c) in the thread panel. Recommendation: (a). Claude Code shows its checklist by the prompt. Claude desktop uses a side pane and Cursor the chat, so no majority exists. Round 12 keeps the plan in the thread with no column, and (a) keeps it in sight without a new step at each change.

## 8. Waves

No time is given: no measured base exists for one.

The owner's review of this spec is open. So the issue files cover the parts that no open question changes, and each part with a gap builds on a view model with no stream behind the gap.

| Issue | What it builds | Why no open question changes it |
|---|---|---|
| [01](issues/01-thread-view.md) | The thread view on a thread source: the top bar, the turns, the fold, the live step, the answer, the system lines. A fake thread source for the tests | Settled by round 12 |
| [02](issues/02-composer.md) | The composer: send, queue, steer, send now, stop, attachments, the mode and the model picks | Settled by round 12, on the commands of the protocol |
| [03](issues/03-cards.md) | The approval card and the question card, answered in place | Settled by round 12 |
| [04](issues/04-owner-label.md) | The owner label as a pure function, with its view model of pull requests | Settled by round 12 |
| [05](issues/05-thread-panel.md) | The thread panel: pull requests, changes, child threads, details, context | Settled by round 12. The Review entry is a link, so each answer to question 7.3 replaces it at a low cost |
| [06](issues/06-new-thread.md) | The new thread page, the repository and place chips, the default mode, the trust step dialog | The runner spec asks for the trust step. The phone part is in issue 10 |
| [07](issues/07-cut-turn-and-delivery.md) | The line of a cut turn with its action, and the delivery line on the device that sent | The runner spec fixes the subtypes. The text that "Resume" sends is one constant, so an answer to question 7.2 changes one line |
| [08](issues/08-agents-plan.md) | The agent's plan | Its place waits for question 7.5 |
| [09](issues/09-phone-home.md) | The phone home list, the push stack and the bottom bar | Settled by round 12. The usage line is one part, so an answer to question 7.1 moves or removes it |
| [10](issues/10-phone-thread.md) | The phone thread screen and the new thread screen | Settled by round 12. Its list of folders follows question 7.4 in one check |

| Wave | Issues |
|---|---|
| 1 | Issue 01: the thread view and the fake source. Issue 04: the owner label. The two do not depend on each other |
| 2 | Issue 02: the composer. Issue 03: the cards. Issue 07: the cut turn and delivery lines. Each on issue 01 |
| 3 | Issue 05: the thread panel, on issues 01 and 04. Issue 06: the new thread, on issue 02 |
| 4 | Issue 09: the phone home list, on issues 03 and 04. Issue 10: the phone thread, on issues 01, 02 and 03 |
| Later | Issue 08 after question 7.5. The parts behind each gap of section 5.14, as their specs land. The full-screen review, in a spec of its own |

Issue 01 does not wait on the server of the runner (runner question 7.2). Its fake source serves the protocol paths from a log in memory, so each screen can be built and tested before the runner serves the app.

## 9. Done when

1. A unit test of the turn view model gives the fold time and count, the live step, and the lead and the body of each answer, for a thread with three finished turns and one running turn.
2. A browser test sends a message, queues a second one while the turn runs, removes it, and cancels the turn. Each action sends the right command, and the screen changes only when the stream answers.
3. A browser test answers an approval card in place. The card becomes a system line after `approval.update`.
4. `ownerOf` gives each case of section 5.8, in its order, in a unit test.
5. A browser test at 390px wide answers an approval card in place on the phone home list. The card leaves "Needs you" after `approval.update`.
6. Each browser test has a score of 60 or more in its pull request, as `docs/testing.md` asks.
7. Each part of section 5.14 that is on the wire reads its data from the fake source, not from a constant.
8. No "Loading..." text shows. No part moves when its data comes.
9. `bun preflight` passes.

## 10. Out of scope

- The window, the sidebar and its rows and bands, the full list, the Workspace list and its sections, the workspace bar and its weekly quota, the keyboard map, notifications and the socket bridge: the spec of the desktop shell.
- The settings screens, the repository settings, and the settings of the keep-awake and of "resume a cut turn": the spec of the desktop shell.
- The full-screen review of changes: a spec of its own.
- The shape of a note and the selection of a part of an answer: the notes spec.
- The pull request tools, the child thread tools and references to other threads: the tools for threads spec.
- The question event, the Codex plan, the limits of a subscription and the list of models: the drivers spec.
- The Expo phone app (decision 0009).
- Themes, a turn map and a live dock.
