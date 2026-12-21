# Spec: tools for threads

Status: a draft. The owner's review of it is open. Section 6 holds the reversible picks of this draft. Section 7 holds the questions that are open, each with a pick. No issue files exist yet. They come after the owner's picks.
Date: 2026-12-21.

This is the sixth of eight specs for threads that a person drives (decision [0014](../../decisions/0014-thread-system-plan.md), decision 1). It builds on [the thread protocol](../thread-protocol/spec.md), [the runner](../runner/spec.md) and [the thread screens](../thread-screens/spec.md). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Decision [0013](../../decisions/0013-product-scope.md) keeps these in the first build: pull request link, watch and CI tools, nested sub-work, read or drive other threads, and a new thread from a thread. The built specs leave all of them to this spec. The thread panel already draws pull requests and child threads, but no source fills the pull requests and its merge buttons are off.

This spec gives an agent in a thread three sets of tools, and gives the screens the data that they wait for:

- **Pull request tools.** The agent opens, links, reads and updates a pull request for its work. The runner reads the state of each linked pull request from GitHub and puts it on the summary of the thread. The merge buttons of the panel work.
- **Child thread tools.** The agent starts a child thread, sends it a message, waits for it, reads it and stops it.
- **References to other threads.** The owner or an agent names another thread, and the agent reads it.

Everything runs on one Mac, through the runner. This spec needs no hub and no sign-in.

The spec is a success when all of these are true:

1. An agent in a Mac thread opens a pull request with a tool. Within 60s the panel shows it with its checks, and "Merge #n" merges it.
2. An agent starts two child threads, waits for both, and gets the final answer of each in one tool result. The owner sees both in the panel and can open each.
3. A kill of the runner while a parent waits on a child loses no child, and the parent can wait again after the restart rule.
4. The owner puts a link to another thread in a message, and the agent reads the last turns of that thread with a tool.

## 2. Facts

### 2.1 The code and the wire

| Fact | Where |
|---|---|
| The Claude driver runs one `query()` for each turn. It passes `settingSources`, `canUseTool`, `spawnClaudeCodeProcess`, the mode, the effort, the model and `resume`. It passes no `mcpServers` and no `allowedTools` | `runner/drivers/claude/driver.ts` (`queryOptions`) |
| `canUseTool` turns each ask into an `approval` event of the thread, except `AskUserQuestion`, which becomes a `question` event | `runner/drivers/claude/driver.ts` (`canUseTool`, `question`) |
| `thread.start` and the summary hold an optional `parent`. `thread.create` has no `parent` field. So no path makes a child thread today | `chat/protocol/schema.ts` (`threadStartEventSchema`), `chat/protocol/thread.ts` (`threadSummarySchema`), `chat/protocol/commands.ts` (`threadCreateSchema`) |
| The thread host copies `parent` from `thread.start` into the summary | `runner/thread/host.ts` |
| The runner serves the app on a Unix socket of mode 0600 in a folder of mode 0700. "Only the processes of the owner reach it." It serves `GET /v1/info`, `GET /v1/threads`, `GET /v1/threads/events`, and the events and commands of one thread | `runner/server/server.ts` |
| A tool name is `server.tool` in an app and `mcp__server__tool` in the stored events. The protocol holds the rules of both forms | `chat/protocol/tool-names.ts` |
| The host has a tool `pr.open`. It takes a title and a body, takes the commits of the sandbox as a bundle, and opens or updates the pull request through the GitHub App. Its approval card shows the pull request (`ApprovalPullRequest`) | `platform/tools/pr.ts`, `chat/protocol/events.ts` |
| The host reads GitHub with a GitHub App. Each token names one repository and asks for one permission. Only `pr.open` gets write. The host learns of a failed check from the `check_suite` webhook | `platform/github/app.ts`, `platform/triggers/ci-red.ts` |
| The runner and the desktop app hold no GitHub credential and call no GitHub API | `runner/`, `desktop/`, a search for `gh ` and `GITHUB_TOKEN` on 2026-12-21 |
| The runner reads the `PATH` of the owner's login shell at start, so a thread finds the owner's tools, `gh` among them | `runner/launchd/shell-path.ts` |
| On the owner's Mac, `gh` is signed in with the scopes `repo`, `read:org`, `gist` and `admin:public_key`, and git uses ssh | `gh auth status` on 2026-12-21, with the account name left out |
| The panel reads `pullRequests` from the summary of the thread. The type `PullRequestView` holds the number, the title, the state, the checks, `fixer`, `tries`, `triesLimit` and `mergeWhenGreen`. "No source fills it yet" | `web/src/components/thread/thread-panel.tsx`, `chat/client/owner-label.ts`, `chat/client/threads/gaps.ts` |
| "Merge #n" and "Merge when green" are buttons with `disabled` set | `web/src/components/thread/thread-panel.tsx` |
| The panel lists child threads from the joined list of summaries, by `parent`. A row of the sidebar shows a child count with a fork icon | `chat/client/thread-panel.ts` (`childThreadsOf`), [desktop shell](../desktop-shell/spec.md) section 5.7 |
| The fold of a turn says "· 1 child thread" from "the tool call of the turn that started the child". That is a gap of this spec | [Thread screens](../thread-screens/spec.md) section 5.14 |
| A link into a thread has the form `<scheme>://threads/<thread id>`. The scheme name waits on the task of the final name | [Desktop shell](../desktop-shell/spec.md) section 5.19 |

### 2.2 The Agent SDK

The repository pins `@anthropic-ai/claude-agent-sdk` 0.3.332. Read through Context7 (`/websites/code_claude_en_agent-sdk`) and in `sdk.d.ts` of the pinned package on 2026-12-21.

| Fact | Where |
|---|---|
| `createSdkMcpServer({ name, tools, instructions, alwaysLoad, timeout })` "Creates an MCP server instance ... This allows SDK users to define custom tools that run in the same process." `tool(name, description, zodShape, handler, { annotations })` defines one tool | `sdk.d.ts` lines 658 to 700 and 10812 |
| "Tool calls are bounded by the MCP tool-call timeout — `options.timeout` (ms) for this server, else the MCP_TOOL_TIMEOUT env var, effectively unbounded by default" | `sdk.d.ts` line 661 |
| A query takes the server under `mcpServers`. Its tools are named `mcp__{server}__{tool}`. `allowedTools` with that name pre-approves a call | [Custom tools](https://code.claude.com/docs/en/agent-sdk/custom-tools), [MCP](https://code.claude.com/docs/en/agent-sdk/mcp) |
| A policy entry `permission_policy: "always_ask"` sends each call of that tool to `canUseTool`, "even where an allow rule or allowedTools covers the tool, and under bypassPermissions". It needs SDK 0.3.301 or later | `sdk.d.ts` line 1326, [TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript) |
| The built-in Agent tool runs a subagent inside the session. Its messages carry `parent_tool_use_id`. Depth defaults to 3 layers (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`), and at least 20 run at once (`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`) | [Subagents](https://code.claude.com/docs/en/agent-sdk/subagents) |
| An Agent SDK session spawns no agent team teammates: "In `-p` mode, including Agent SDK sessions" a named subagent "runs as an ordinary subagent" | [Agent teams](https://code.claude.com/docs/en/agent-teams) |

### 2.3 Comparable products

Read on 2026-12-21.

| Product | What it does | Where |
|---|---|---|
| Claude Code | Subagents through the Agent tool, in the same session. Background subagents send a notice to the main agent when they end. `SendMessage` reaches a subagent, a teammate or another local session. The owner names another session with `@` and its name | [Subagents](https://code.claude.com/docs/en/agent-sdk/subagents), [Cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging) |
| Claude Code desktop | After a pull request opens, it tracks its CI "using the GitHub CLI under the hood". Auto-fix is opt-in. With auto-merge on, it "will also attempt to merge PRs once all checks pass" | [Preview, review and merge](https://claude.com/blog/preview-review-and-merge-with-claude-code) |
| Codex CLI | Experimental multi-agent tools: `spawn_agent`, `send_input`, `resume_agent`, `wait` and `close_agent`. `agents.max_threads` defaults to 6 and `agents.max_depth` to 1: "allows a direct child agent to spawn but prevents deeper nesting" | [Codex subagents](https://developers.openai.com/codex/subagents) |
| Cursor | Subagents nest one level below a subagent of the main agent, by a staff reply. No primary doc states the limit | [Cursor forum](https://forum.cursor.com/t/official-nesting-depth-for-subagents-how-deep-is-reliable-in-current-cursor/167883) |
| Conductor | "Conductor uses GitHub from your terminal environment" (`gh auth status`). Its Checks tab uses the gh CLI. Its PR page shows checks and comments, edits the title and the body, and merges | [Conductor workflow](https://www.conductor.build/docs/concepts/workflow), [Checks tab](https://www.conductor.build/blog/checks-tab), [0.73.0](https://www.conductor.build/changelog/0.73.0-pr-page) |
| T3 Code | The tools that it gives an agent: `delegate_task`, `task_status`, `task_cancel`, `t3_thread_wait`, `t3_thread_send`, `t3_thread_read`, `t3_thread_interrupt`, and for pull requests `pull_request_create`, `pull_request_read`, `pull_request_update`, `pull_request_merge`, `pull_request_review`, `link_pull_request`, `watch_pull_request`, `ci_logs` and `ci_rerun`. Its brief to a child: "As a subagent or child, do the work yourself. Start no subagents unless your task says to" | The tool list of a T3 Code agent session, read on 2026-12-21 |

### 2.4 GitHub

| Fact | Where |
|---|---|
| A 304 answer to an authorized conditional request "does not count against your primary rate limit" | [REST best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api) |
| Auto-merge must be on for the repository first. "The option to enable auto-merge is shown only on pull requests that cannot be merged immediately" | [Automatically merging a pull request](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/automatically-merging-a-pull-request) |
| `gh pr merge --auto` on a pull request with nothing left to wait for fails with "Pull request is in clean status". The cause is not documented | [Community discussion 53088](https://github.com/orgs/community/discussions/53088) |

## 3. Terms

The terms of [the protocol spec](../thread-protocol/spec.md) and [the runner spec](../runner/spec.md) hold. This spec adds:

| Term | Meaning |
|---|---|
| Thread tool | A tool that the runner gives the agent of a thread. It acts on threads or on pull requests |
| Child thread | A thread that another thread started. Its `thread.start` names that thread as `parent` |
| Parent | The thread that started a child thread |
| Linked pull request | A pull request that the runner tracks for a thread |
| The watch | The part of the runner that reads the state of each linked pull request from GitHub |
| Auto-fix | The watch sends a failed check to the agent of the thread, so it fixes it |
| Reference | A link to a thread in the text of a message |
| Notice | A message that the runner sends to a thread for another thread or for the watch, not for the owner |

## 4. Rules

1. **The runner does each act.** A tool calls the runner. The runner checks the limits, writes the entries and does the work. An agent never writes to the store of the runner.
2. **A tool knows its caller.** The runner gives each thread its own tool server, so each call names its thread without an input. An agent cannot act as another thread.
3. **A child is a thread.** A child thread has its own log, queue, driver, approvals and restart rule, as any thread. The owner can open it, steer it and stop it.
4. **No tool widens a mode.** A child runs in the mode of its parent or in a narrower one. A tool never sets `bypassPermissions` for a child of a parent that does not have it.
5. **The owner merges.** The agent asks the owner before each merge. The tool that merges always gives an approval card, in each mode.
6. **The runner never reads a GitHub token.** It runs `gh`, and `gh` holds the sign-in. This follows decision 0013, decision 1: "Each driver runs the provider's own CLI with the sign-in that the CLI holds."
7. **Each act has one effect.** A command that a tool or the watch sends has an id that the runner makes from its cause. A second send after a restart gets the first receipt (protocol rule 6).

## 5. Design

### 5.1 The parts

```text
agent ──tool call──▶ tool server of the thread (in the runner process)
                        │
                        ├── child tools ──▶ thread hosts (create, send, cancel, read)
                        ├── PR tools ─────▶ gh (push, create, edit, merge)
                        └── read tools ───▶ store
the watch ──gh api──▶ GitHub ──▶ pull request rows in the store ──▶ summary ──▶ panel
```

- **`runner/tools/`**: the definitions of the tools, with no driver code. Each tool is a zod input, a description and a handler that takes the context of the calling thread.
- **The Claude driver** makes one in-process server for each thread with `createSdkMcpServer` and passes it under `mcpServers` (question 7.1).
- **`runner/github/`**: a small client that runs `gh` with a time limit, parses its JSON, and maps its errors. Tests replace it with a fake.
- **The watch**: one loop in the runner (section 5.5).
- **The store** gets two tables (section 5.8).

### 5.2 The tool set

Two servers, `thread` and `pr`. So the names follow `chat/protocol/tool-names.ts`: `thread.start` is `mcp__thread__start` in the stored events. These names reach each agent prompt and each stored event, so they are hard to change later.

| Tool | Input | What it does | Result |
|---|---|---|---|
| `thread.start` | `title`, `prompt`, `model` (optional), `mode` (optional) | Makes a child thread in the place of the caller, with `parent` set, and sends `prompt` as its first message | The id and the link of the child |
| `thread.send` | `thread`, `text`, `how` (`auto` or `interrupt`, default `auto`) | Sends a message to a thread of this runner, with a notice mark (section 5.4) | The command receipt |
| `thread.wait` | `threads` (1 to 6 ids), `timeoutSec` (default 600, at most 3600) | Waits until each thread is not `running`, or the time ends | For each thread: its state, and the final answer of its last turn, cut to 4,000 characters |
| `thread.read` | `thread`, `turns` (default 3, at most 20), `before` (optional cursor), `steps` (default false) | Reads a thread of this runner (section 5.6) | The title, the state, the place, the parent, and the turns |
| `thread.stop` | `thread` | Cancels the turn of a child or a grandchild of the caller | The command receipt |
| `thread.list` | `scope`: `children` (default) or `all` | Lists threads of this runner | Summaries: id, title, state, parent, last time |
| `pr.open` | `title`, `body`, `draft` (default false), `base` (optional) | Pushes the branch of the place, opens a pull request with `gh pr create`, and links it | The number, the link and the state |
| `pr.link` | `number` or `url` | Links a pull request that exists | The same as `pr.read` |
| `pr.read` | `number` (optional: the last linked one) | Reads the pull request live from GitHub | The state, the draft mark, the merge state, the review state, each check with its state, and the link |
| `pr.check_log` | `number` (optional), `check` | The log of a failed check, from `gh run view --log-failed` | The last 300 lines |
| `pr.update` | `number` (optional), `title`, `body`, `ready` (each optional) | Edits the pull request, or marks a draft ready for review | The same as `pr.read` |
| `pr.watch` | `number` (optional), `fix` (true or false) | Turns auto-fix on or off for one pull request (section 5.5) | The watch state |
| `pr.merge` | `number` (optional), `when`: `now` or `green` | Asks the owner, then merges or sets "merge when green" (section 5.5) | The merge state |

- The `pr` tools act only on a pull request of the repository of the place of the thread. `pr.link` refuses another repository.
- `pr.open` refuses on the default branch, with a message that tells the agent to make a branch first. It refuses a branch with no commit ahead of the base.
- `pr.merge` has `permission_policy: "always_ask"`, so it gives an approval card in each mode (section 2.2). The card fills `pullRequest` of the `approval` event, so the card of the screens shows the pull request with no new part. Each other tool follows the mode of the thread, as the other tools of the agent do (runner rule 5).
- A tool that fails returns an MCP error result with a plain sentence, as "gh is not signed in. Run `gh auth login` on the Mac." The turn goes on.
- The server gives a short `instructions` text: what a child thread is, that a child shares the folder of the parent, and that the agent should wait for a child before it changes the same files.

### 5.3 Child threads

**Start.** `thread.start` sends a `thread.create` command to the runner core, from the tool server, with `parent` set to the caller and a new thread id. The child gets:

- The place of the parent: the same repository, branch and folder (section 6, item 3).
- The provider of the parent. The model of the input, or the model of the parent. The runner refuses a model that its list does not hold.
- The mode of the input, or the mode of the parent. The runner refuses a wider mode (rule 4). The order from narrow to wide: `plan`, `default`, `acceptEdits`, `auto`, `bypassPermissions`.
- A title from the input.

**Limits.** These are constants in `runner/tools/limits.ts` (section 6, item 1):

| Limit | Value | What happens at the limit |
|---|---|---|
| Depth | 1: a child thread has no `thread.start` | The tool is not in the server of a child |
| Running children of one parent | 6 | `thread.start` refuses with `children_busy`, and names the running ones |
| Children of one parent that are not archived | 20 | `thread.start` refuses with `children_full` |

**In the parent's turn.** The call of `thread.start` is a tool step. The screens show it as a child card: the title, a live state mark from the summary of the child, and "Open". The call of `thread.wait` shows as one line with a live mark for each child. The fold of a finished turn counts the `tool.input` events of `thread.start` for "· 1 child thread". The child id comes from the `tool.result`, which is JSON.

**In the sidebar.** A child shows folded under its parent row (question 7.6). A child that needs the owner also shows in "Needs you", as each thread does.

**The approvals of a child.** An approval or a question of a child goes to the owner, in the child, as in any thread. It never goes to the parent. `thread.wait` returns when the child enters `waiting`, with that state, so the parent knows that the child waits for the owner.

**When the child ends a turn.** If no `thread.wait` of the parent covers the child, the runner sends the parent a notice: "Child thread <title> finished: <first 2,000 characters of the answer>." It is a `message.send` with `how: auto`, so it starts a parent turn when the parent is idle, and it waits in the queue when the parent runs. Claude Code does the same for a background subagent (section 2.3). The command id is `notice:<child>:<turn>`, so a restart cannot send it twice (rule 7).

**Stop.** A stop of the parent's turn aborts its open `thread.wait` call, as any tool call. The children run on. The owner stops a child in the child, or from its row in the panel. A delete of the parent cancels the turn of each child that runs. The children stay. Their `parent` then names no thread, so the screens show them as top-level threads.

**A restart of the runner.** Each child is a thread, so the restart rule decides for it alone (runner spec 5.5). A parent turn that was cut while it waited resumes with the note of the runner. The agent then calls `thread.wait` again. The limits count from the store at start, not from memory.

### 5.4 The messages of an agent

A message that an agent or the runner sends must never read as the owner's words.

- `message.send` and `thread.create` get an optional `from` (protocol rule 7): `{ kind: "thread", thread, toolUseId }`, or `{ kind: "watch", repository, number }`.
- The `user.message` that such a command writes keeps `from`.
- The screens show a message with `from` as a notice row: "From <thread title>" with a link, or "From the watch of #421". It never shows as a message of the owner.
- The socket of the app refuses a command with `from`. Only the tool server and the watch set it. They call the core in the same process.
- `thread.create` gets an optional `parent`. The app may set it, so the owner can start a child from the panel later. The runner checks that the parent is a thread of this runner.

### 5.5 Pull requests

**Link.** A thread has a pull request in three cases:

1. `pr.open` opened it.
2. `pr.link` linked it.
3. The watch found an open pull request whose head is the branch of the place of the thread. This covers an agent that ran `gh pr create` in its shell. A child thread gets no pull request this way, because it shares the branch of its parent.

Each link writes an entry `pr.link` to the log of the thread: `{ repository, number, url, title, by }`, with `by` of `tool` or `branch`. So the thread shows "Opened #421" at its place in the turn, and a reader of the log knows the pull requests of a thread.

**The watch.** One loop in the runner reads each linked pull request that is open, with `gh api graphql`. One query gives the state, the draft mark, the merge state, the review decision, the auto-merge request and the rollup of checks. The pace (section 6, item 4):

| Case | Pace |
|---|---|
| A check runs, or a window shows the thread | 30s |
| Else, while the pull request is open | 5m |
| After a merge or a close | One last read, then none |
| A `pr.*` tool call or a panel button | A read at once |

Ten open pull requests at the fast pace are 1,200 queries an hour. The GraphQL limit of the owner's `gh` sign-in is 5,000 points an hour (`gh api rate_limit` on 2026-12-21). The point cost of this query is not measured yet. The first issue of wave 3 measures it.

The watch keeps the result in the `pull_requests` table and puts it on the summary of the thread as `pullRequests`, in the shape of `PullRequestView` (section 5.7). The summary goes out on `GET /v1/threads/events`, as each change does. The panel reads it there today.

**Auto-fix.** When a check fails on a linked pull request with auto-fix on, the watch sends a notice to the thread: "The check <name> failed on #421. Read its log with `pr.check_log`, fix it, and push." The watch counts the tries. It stops after 3 tries in a row and leaves the pull request to the owner. A run where each check passes sets the count to 0. The summary carries `fixer`, `tries` and `triesLimit`, so the panel shows "Try 2 of 3". The command id is `fix:<pr>:<head sha>:<check>`, so one failure on one commit gives one notice. Auto-fix is off by default (question 7.4). The agent turns it on with `pr.watch`, and the owner with a switch on the card.

**The buttons of the panel.** Each button sends a command to the runner. The runner runs `gh` and the watch reads again.

| Button | Command | What the runner does |
|---|---|---|
| "Merge #421" | `pr.merge` with `when: now` | `gh pr merge <n> --<method>`, with the method of section 6, item 5 |
| "Merge when green" | `pr.merge` with `when: green` | See question 7.3 |
| "Merges when green" (set) | `pr.merge` with `when: off` | Takes back the auto-merge request, or the runner's own mark |
| "Ready for review" (a draft) | `pr.ready` | `gh pr ready <n>` |
| "Ask to fix #33" | `message.send` | As today (thread screens 5.8) |
| "Stop the fix" | `pr.fix` with `on: false`, then `turn.cancel` of the fix turn | Auto-fix goes off for that pull request |
| "Open PR" | None | Opens the link in the browser, as today |

The new commands `pr.merge`, `pr.ready` and `pr.fix` hold the thread, the repository and the number. They get receipts as any command (protocol 5.5). The hub mailbox can carry them later with no change.

**Sign-in.** The runner runs `gh` with the `PATH` of the owner's shell. At start and every 10m it runs `gh auth status`. With no sign-in, the summary carries no `pullRequests`, the panel says "Sign in to GitHub with `gh auth login` on this Mac", and each `pr.*` tool returns that sentence. Question 7.2 holds the other options.

### 5.6 References to other threads

**The form.** A reference is the link of a thread in the text of a message: `<scheme>://threads/<thread id>` (question 7.5). The scheme is the constant of the desktop shell, until the task of the final name.

- The composer gets a mention picker: `@` opens a list of threads by title, from the joined list of the desktop shell. A pick puts the link in the text, and the composer and the message show it as a chip with the title.
- The app adds no field to the draft. An agent sees the link in the text, as Claude Code and T3 Code show the name or the id of a session (section 2.3).
- The tool server gives the agent this in its `instructions`: a link of that form names a thread, and `thread.read` reads it.

**What the agent can read.** `thread.read` reads any thread of this runner, archived ones too. It gives:

- The title, the state, the place, the provider, the model and the parent.
- The last `turns` turns, oldest first. For each turn: the message of the owner or the notice, the final answer, the status of the `result`, and the pull requests that the turn linked.
- With `steps: true`, each step of those turns as one line: the tool name and a short input, as the fold of the screens shows it.
- A cursor for older turns.
- At most 30,000 characters. A longer text is cut at the oldest turn, with a cursor.

A thread of the hub or of another Mac is not readable until the hub copy exists. The tool says so.

**Drive.** `thread.send` reaches any thread of this runner, as Claude Code `SendMessage` and T3 Code `t3_thread_send` do. `thread.stop` reaches only the children of the caller, so an agent cannot stop the owner's other work. A message to a thread that is not a child shows the notice row in that thread (section 5.4).

### 5.7 The map to the wire

All changes are additive under protocol rule 7.

| Change | Where |
|---|---|
| `thread.create` gets optional `parent` and `from` | `chat/protocol/commands.ts` |
| `message.send` gets optional `from` | `chat/protocol/commands.ts` |
| `user.message` gets optional `from` | `chat/protocol/schema.ts` |
| A new event `pr.link` | `chat/protocol/schema.ts`, `chat/protocol/events.ts` |
| New commands `pr.merge`, `pr.ready`, `pr.fix` | `chat/protocol/commands.ts` |
| The summary gets optional `pullRequests`, in the shape of `PullRequestView`, plus `url`, `draft` and `repository` | `chat/protocol/thread.ts`. `PullRequestView` moves from `chat/client/owner-label.ts` to the protocol |
| The summary gets optional `github`: `signed_in` or `signed_out` | `chat/protocol/thread.ts`, or `GET /v1/info` |

The gaps of thread screens 5.14 that this spec closes:

| Gap | Closed by |
|---|---|
| Pull requests, their checks, who fixes a check, the try count | The watch, `pullRequests` on the summary |
| Merge, merge when green | `pr.merge` |
| The Review entry ("Open PR") | `url` of the open card |
| "· 1 child thread" in the fold | `tool.input` of `thread.start` |
| "Ready to merge" and "Merged" in the state pill | `pullRequests` |
| "You stopped the fix of #214." | The `from` of the fix notice of that turn |

The changes of the worktree and the commits to push stay a gap (section 10).

### 5.8 The store

One new table, with Drizzle, in `runner/store/` (AGENTS.md):

| Table | What it holds | Key |
|---|---|---|
| `pull_requests` | The thread, the repository, the number, how it was linked, the last read as JSON, the time of that read, auto-fix on or off, the tries, the runner's own merge-when-green mark | The thread, the repository and the number |

- The children of a thread need no table: the `parent` of each `thread.start` gives them.
- A `thread.wait` lives in memory. A restart ends it with the turn, so it needs no table.
- A delete of a thread removes its rows of `pull_requests` in the same transaction.

## 6. Decisions

The reversible picks of this draft. The owner may change each one.

1. **The limits: depth 1, 6 running children, 20 open children.** Codex defaults to depth 1 and 6 threads. T3 Code tells a child to start no subagents. Claude Code allows 3 layers and 20 at once, but its subagents share one session and one context. A child thread is a full session with its own cost, so this draft takes the narrower limits of Codex. A constant can grow later.
2. **The children run on when the parent's turn stops.** A child is a thread of its own (rule 3). Claude Code background sessions and T3 Code delegate threads go on after their parent stops. A delete of the parent cancels the turns of its children, so no child works for a thread that is gone.
3. **A child works in the place of its parent.** Claude Code and Codex subagents share the folder of the session. T3 Code can give a child its own worktree, and Conductor gives each workspace one. The runner makes no worktree today: the isolation of a place is a gap of the runner (thread screens 5.14). So a child shares the folder, and the tool instructions say so. A worktree for a child comes with that gap.
4. **The pace of the watch: 30s while a check runs or a window shows the thread, else 5m.** Ten pull requests at 30s stay under a quarter of the GraphQL limit. No product publishes its pace.
5. **The merge method: the first that the repository allows, in the order squash, merge, rebase.** The repository's own list decides, so a merge never fails on a method that the repository turned off. Squash first, because the commits of this repository end in `(#n)`, the mark of a squash merge.
6. **`pr.open` needs no approval of its own.** An agent can run `gh pr create` in its shell in the same mode. An approval on the tool only would push the agent to the shell, and the link would come only from the branch. The merge keeps its approval (rule 5).
7. **A notice when a child ends, not only a wait.** Claude Code sends a notice when a background subagent ends. T3 Code tells the parent to wait for the next step and not to poll. A notice lets a parent end its turn and still get the result.
8. **`thread.send` reaches any thread of the runner, and `thread.stop` only children.** Decision 0013 keeps "read or drive other threads". Claude Code and T3 Code let an agent message any local session. A stop is harder to undo than a message, so it stays inside the family of the caller.
9. **The link from the branch skips child threads.** A child shares the branch of its parent, so a link by branch would show one pull request in two threads.

## 7. Open questions

The rally page holds each question with a visual. Each has a pick.

1. **How do the tools reach the agent?** This sets the tool names that agents learn and the trust boundary of a call.

   | Option | The data |
   |---|---|
   | **Pick: an in-process MCP server for each thread in the Claude driver, from tool definitions in `runner/tools/` that no driver owns** | `createSdkMcpServer` runs the handler in the runner process, so the handler knows its thread with no token (rule 2). No new process and no new socket. The drivers spec maps the same definitions to Codex and ACP later. ACP `session/new` takes `mcpServers`, so a stdio bridge fits it. Codex: not checked in this draft |
   | A stdio MCP server, `agents mcp`, for all providers from the first day | One path for each provider. Each thread then needs a token in the environment of the agent, so the bridge knows the caller. The agent can read that token in its shell, and so act as its thread from a script |
   | A CLI that the agent runs in its shell, as the `agents runs` skill does today | No MCP. Each call is a shell call, so it needs an approval in `default` mode, and the agent must learn the CLI from a skill. No tool card: the screens see a Bash step, not a child |

2. **Who reads GitHub on the Mac, with which sign-in?**

   | Option | The data |
   |---|---|
   | **Pick: the runner runs `gh`, with the owner's `gh` sign-in** | Conductor and Claude Code desktop both use the GitHub CLI (section 2.3). The owner's `gh` has `repo` (section 2.1). The runner never reads a token (rule 6). It works with no hub. The cost: a process for each read. Not measured |
   | A token that the owner gives the app, kept in the Keychain | The app then holds a token, against decision 0013, decision 1. A second sign-in to keep up |
   | The GitHub App of the hub, with its webhook | The host has it, with `check_suite` webhooks (section 2.1), so no poll. It needs the hub copy and the sign-in specs first, so the Mac gets no pull request data in this build. It can replace the poll for threads that the hub copies, later |

3. **What does "Merge when green" do?**

   | Option | The data |
   |---|---|
   | **Pick: GitHub auto-merge when GitHub takes it, else the watch merges when each check passes** | GitHub auto-merge merges while the Mac sleeps, and it follows branch protection. But GitHub shows it only on a pull request that "cannot be merged immediately", and it needs the repository setting (section 2.4). A repository with no required check refuses it. The fallback covers those, and the card says "Merges when green on this Mac" then |
   | GitHub auto-merge only. The button is off where GitHub refuses it | Simple, and it never merges from a Mac that the owner closed. In a repository with no required check, the button never works |
   | The watch merges, always | One rule for each repository. It merges only while the Mac is awake, and it can merge before a slow check that is not in the rollup yet starts. Claude Code desktop does this ("attempt to merge PRs once all checks pass") |

4. **Is auto-fix on or off by default?**

   | Option | The data |
   |---|---|
   | **Pick: off. The agent or the owner turns it on for one pull request** | Claude Code desktop: "you can also enable auto-fix". T3 Code watches a pull request only when the agent asks. Conductor has no auto-fix. Each fix is a turn that costs, and it starts with no message of the owner |
   | On for each pull request that a tool opened, 3 tries | The owner label of the screens already has "Agent fixing" and "Try 2 of 3". A failed check gets work at once, while the owner is away |

5. **What is the form of a reference?**

   | Option | The data |
   |---|---|
   | **Pick: the link of the thread in the text, shown as a chip** | Claude Code puts the session name in the text. T3 Code puts the thread id in the text. No wire change. The link is the same one that opens the thread from another app |
   | A `references` field on the draft and on `user.message`, beside the text | A screen can draw a chip with no parse, and a reader knows each reference. It is a wire field that stays (protocol rule 7). No product among the five does it |
   | A plain thread id in the text | Short. An owner cannot click it, and an id says nothing to a person |

6. **Where does a child show in the sidebar?**

   | Option | The data |
   |---|---|
   | **Pick: folded under its parent row. The child count opens the fold** | The row of the desktop shell already shows a child count with a fork icon (section 2.1). The list stays one row for each task. A child that needs the owner shows in "Needs you" |
   | Only in the panel of the parent and in "Needs you" | The least noise. The owner cannot reach a child from the list. A child whose parent is gone shows at the top level |
   | Its own row, with a parent mark | Each thread is a row. With 6 children, one task fills the sidebar |

## 8. Waves

A draft order. The issue files come after the owner's picks.

| Wave | Work |
|---|---|
| 1 | The protocol additions of section 5.7, in one protocol change. The tool definitions in `runner/tools/` and the in-process server of the Claude driver, with `thread.read` and `thread.list` first. The `gh` client with its fake |
| 2 | `thread.start`, `thread.send`, `thread.wait`, `thread.stop`, the limits, the notice. The child card, the wait line and the fold count in the screens |
| 3 | `pr.open`, `pr.link`, `pr.read`, `pr.update`, `pr.check_log`. The watch and the `pull_requests` table. `pullRequests` on the summary |
| 4 | `pr.merge` with its approval, the panel buttons, auto-fix and `pr.watch`. Merge when green |
| 5 | The mention picker and the chip. The notice row. The child fold in the sidebar |

## 9. Done when

1. Each item of section 1 passes in a test against the fake SDK and the fake `gh`.
2. One run on a real repository opens a draft pull request with `pr.open`, marks it ready, and merges it with the panel button. The run is recorded for a replay.
3. A test kills the runner while a parent waits on two children. After the restart, no child is lost, no notice is sent twice, and the parent can wait again.
4. A tool call from a child cannot start a grandchild, and a child cannot get a wider mode than its parent.
5. `pr.merge` gives an approval card in `bypassPermissions` mode.
6. The panel shows the pull requests of a Mac thread with no fixture source.
7. `bun preflight` passes.

## 10. Out of scope

- The Codex and ACP map of the tool definitions: the drivers spec.
- A worktree for a child thread, and the changes of a worktree with the commits to push: the runner, with the isolation gap of thread screens 5.14.
- The pull requests of host threads, and a watch that runs while the Mac sleeps: the hub copy spec. The GitHub App of the host can serve the copy then.
- A read of a thread on another runner or on the hub: the hub copy spec.
- Review comments, a review by the agent, and a reply to a review: later work. T3 Code has `pull_request_review` and `pull_request_respond`. The owner's use has not asked for them in a thread.
- Code hosts other than GitHub (decision 0013, decision 2).
- The full-screen review of changes: a spec of its own.
- A new thread from a thread that the owner starts from the panel. `thread.create` takes `parent` from the app (section 5.4), and the screens can add the button later.
