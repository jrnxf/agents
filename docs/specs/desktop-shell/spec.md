# Spec: the desktop shell

Status: a draft. The owner's review of it is open. Section 6 holds the picks that this draft makes. Section 7 holds the questions that are open. The spec is written with the recommended answer of each question in place. Each issue file in `issues/` names the question that can change it.
Date: 2026-12-20.

This is one of the eight specs for threads that a person drives (decision [0014](../../decisions/0014-thread-system-plan.md), item 1). It builds on [the thread protocol](../thread-protocol/spec.md) and [the runner](../runner/spec.md). The screens inside a thread are the spec of the thread screens (`docs/specs/thread-screens/spec.md`). That spec also owns the owner label of a thread, and the rules of the phone home list and the phone thread screen. The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Decision [0010](../../decisions/0010-a-thin-electron-shell.md) says that the Mac app is a thin Electron shell around the one web UI. This spec makes the shell exact. It covers the main process, the window, the line from the window to the runner on the same Mac, the sidebar around the threads, the Workspace screens, the keys, the menus, the notifications, the links into a thread, and the look in light and dark.

The build of this spec adds the folder `desktop/` (the main process and the preload) and the screens of the shell in `web/`. It adds the state that the phone can reuse to `chat/client` (decision [0008](../../decisions/0008-two-uis-on-one-core.md)). It changes no wire: a part that needs data the wire does not give is a gap in section 5.24 (decision 0014, item 5).

The spec is a success when all of these are true:

1. The Mac app opens a window of 1512 × 945 points. It shows the threads of the runner on the same Mac, with no hub.
2. The window reads the runner over its Unix socket through the main process. A frame of agent HTML in the window cannot reach the runner.
3. The window says when the runner is not running, when it restarts, and when its version does not match. It never shows a blank list for those cases.
4. The thin sidebar grows into the full list over the window in 280ms. Each row keeps its place and grows into a band with three parts.
5. "Needs you" shows a count and filters the list to the threads that wait for the owner.
6. Each part of the shell maps to a wire event, a runner call or a local state, or it is in the gap table.

## 2. Facts

The facts of other products were read on 2026-12-20. "No primary source found" means a search found no page that the product owns.

| Fact | Where |
|---|---|
| The runner serves the paths of protocol section 5.11 on the same Mac, over a Unix socket of mode `0600`. The main process of the shell passes the requests of the window on | The owner's decision of 2026-12-20, recorded in section 6. [The runner spec](../runner/spec.md), section 5.7. The runner spec still lists the question as open (its question 7.2) |
| The runner is its own program, started at login as a launchd agent | The owner's decision of 2026-12-20, recorded in section 6. The runner spec still lists the question as open (its question 7.1) |
| A summary holds the id, the runner, the title, the state name, a "needs you" mark, the place (repository, branch, folder), the provider, the model, the parent, the times of the first and the last entry, the last `seq` and the archived mark. The hub adds the line of the owner and the mailbox count | [Protocol](../thread-protocol/spec.md) sections 5.1 and 5.8 |
| The state name is one of five: `idle`, `running`, `waiting`, `ended`, `failed` | `chat/protocol/session.ts` (`SessionState`) |
| The seen mark is a `seq` that only grows. Each source stores it with `PUT /v1/threads/:thread/seen`. The summary does not carry it | Protocol section 5.8 |
| `GET /v1/info` gives the kind of a source, its id, its name, and the lowest and highest version it speaks. A source that does not speak the version of the app answers "update the app" or "update the server" | Protocol section 5.10 |
| `tail=<n>` reads the log from the start of the turn that is `n` turns before the last one. So `tail=0` reads the last turn | Protocol section 5.4 |
| `thread.create` carries the runner, the place, the provider, the model, the permission mode and a first message | Protocol section 5.5 |
| `rate_limit.sample` is a host event. The host service writes it | Protocol section 5.2 |
| The wire has no question from the agent and no answer to one. The drivers spec adds them | Protocol section 7, question 6. Runner spec section 8 |
| At a restart, the runner writes a `result` with the status `error`, the terminal reason `runner_restart` and a subtype `runner_restart_<outcome>`: `resume`, `cancel`, `approval`, `limit`, `setting` or `no_session` | [Runner spec](../runner/spec.md) section 5.5 |
| The keep-awake setting has three values: off, on power only (the default), and also on battery | Runner spec section 5.6 and section 6, item 3 |
| The setting "resume a cut turn" is on by default, with an override for each repository. Each driver lists the modes of its provider, and the app can set a default mode for each repository | Runner spec section 6, items 1 and 4 |
| `chat/client/session-stream.ts` reads a stream with `fetch` and a body reader. `chat/client/run-stream.ts` reads with `EventSource`, for the run page of today | The code. Decision 0008 notes the `EventSource` reader |
| A key check (`isShortcut`), a two-key chord (`chord`), a text-field check (`isTextTarget`) and an open-layer check (`openLayer`) exist | `web/src/lib/shortcut.ts` |
| The theme is `system`, `light` or `dark`, stored under the key `theme`. The web UI toggles the class `dark` on the root element | `web/src/lib/theme.ts` |
| The week of the plan comes from the host API today: `GET /api/usage`, window `seven_day`, read each 30s | `web/src/api/queries.ts` (`usageQuery`), `web/src/routes/usage.tsx` |
| The routes of the web UI today: `/`, `/overview`, `/threads/$threadId`, `/agents/$agentId`, `/runs`, `/runs/$runId`, `/known-issues`, `/tickets`, `/schedule`, `/machine`, `/usage`, `/settings`, `/repositories/$owner/$name`, `/approve/$runId` | `web/src/router.tsx` |
| `protocol.handle(scheme, handler)` serves a custom scheme from the main process. Its request carries `initiatorOrigin`, the origin that made it: `null` for an opaque origin, and absent for a request that the browser started itself. The page cannot set it | [Electron `protocol`](https://www.electronjs.org/docs/latest/api/protocol), read through Context7 |
| `protocol.registerSchemesAsPrivileged` takes `standard`, `secure`, `supportFetchAPI`, `stream`, `corsEnabled` and others. Each is false by default. A scheme without `corsEnabled` "can not be loaded across origins" | The same page, and [Electron `CustomScheme`](https://www.electronjs.org/docs/latest/api/structures/custom-scheme), read through Context7 |
| On macOS, `app.setLoginItemSettings({ type: 'agentService', serviceName })` registers a launchd agent through `SMAppService`. Its plist must be in `Contents/Library/LaunchAgents` of the app. `getLoginItemSettings` needs the same `type` and `serviceName`, and gives `not-registered`, `enabled`, `requires-approval` or `not-found`. An app that is not signed and notarized may fail to register with no sign | [Electron `app`](https://www.electronjs.org/docs/latest/api/app), read through Context7 |
| `app.setAsDefaultProtocolClient` registers a link scheme. On macOS, the scheme must be in the `Info.plist` of the app | The same page |
| `globalShortcut.register` returns `false` and fails with no sign when another app holds the key | [Electron `globalShortcut`](https://www.electronjs.org/docs/latest/api/global-shortcut) |
| An IPC handler must check `event.senderFrame.origin` at once. An app must limit navigation (`will-navigate`) and the creation of new windows (`setWindowOpenHandler`) | [Electron security](https://www.electronjs.org/docs/latest/tutorial/security), read through Context7 |
| Codex: a turn-end alert can be never, only in the background, or always. Approval and question alerts each have an on/off. The defaults are not stated | [learn.chatgpt.com/docs/notifications.md](https://learn.chatgpt.com/docs/notifications.md) |
| ChatGPT desktop: an alert when a reply ends while the app is in the background. "Launch at Login" is off by default. The app can show in the menu bar, the Dock, or both. Option+Space opens a chat | [ChatGPT desktop release notes](https://help.openai.com/en/articles/9703738-desktop-app-release-notes) |
| Claude desktop: Quick Entry opens from double-tap Option or Option+Space. The setup page tells the user to tick "Turn on shortcut". The app can run with no window | [Claude Quick Entry](https://support.claude.com/en/articles/12626668-use-quick-entry-with-claude-desktop-on-mac.md) |
| Docker Desktop: "Start Docker Desktop when you sign in" is off by default. The Dashboard shows "Starting the Docker Engine..." and an error dialog with the reason when the engine fails | [Docker settings](https://docs.docker.com/desktop/settings-and-maintenance/settings/), [Docker release notes](https://docs.docker.com/desktop/release-notes/) |
| Codex keys: new chat ⌘N, command menu ⌘K or ⌘⇧P, sidebar ⌘B, settings ⌘,, next and previous chat ⌘⇧] and ⌘⇧[, the key list ⌘/, the next chat that needs attention ⌘⌥A. On the same page, ChatGPT takes ⌘⇧N for a temporary chat | [learn.chatgpt.com/docs/reference/commands.md](https://learn.chatgpt.com/docs/reference/commands.md) |
| Slack keys: settings ⌘,, start a search ⌘K or ⌘G. GitHub Desktop keys: settings ⌘, | [Slack shortcuts](https://slack.com/help/articles/201374536-Slack-keyboard-shortcuts), [GitHub Desktop shortcuts](https://docs.github.com/en/desktop/overview/github-desktop-keyboard-shortcuts) |
| Links that open one conversation: `claude://claude.ai/chat/<id>` and `codex://threads/<id>`. Slack: `slack://channel?team=…&id=…` | [Claude links](https://support.claude.com/en/articles/14729294-open-claude-desktop-with-a-link.md), Codex commands page above, [Slack deep links](https://docs.slack.dev/interactivity/deep-linking) |
| A custom scheme in GitHub Desktop led to a remote code execution bug in 2017 | [GitHub bounty write-up](https://bounty.github.com/2017/05/21/github-desktop-rce.html) |
| Claude desktop, Ollama and Slack download an update and apply it at the next restart. Ollama shows "Restart to update" | [Claude desktop updates](https://claude.com/docs/third-party/claude-desktop/updates), [Ollama FAQ](https://docs.ollama.com/faq), [Slack updates](https://slack.com/help/articles/360048367814-Update-the-Slack-desktop-app) |
| Round 12 of the mocks: the sidebar is 232px. The full list grows in 280ms with `cubic-bezier(0.32, 0.72, 0, 1)`. A band opens with `grid-template-rows` from `0fr` to `1fr` in 300ms, and its text fades in over 220ms after 140ms | Round 12 of the mocks |

For Cursor, Linear and GitHub Desktop, the research found no primary source for most of the behaviors above. A row of section 6 says so where it matters.

## 3. Terms

The terms of the protocol spec (section 3) and the runner spec (section 3) hold. This spec adds:

| Term | Meaning |
|---|---|
| Shell | The Electron app: the main process, the preload, the window and its menus |
| Window | The one browser window of the shell. It loads the web UI |
| App origin | `app://app`, the origin of the web UI inside the shell |
| Bridge | The path `/runner/` of the app origin. The main process serves it and passes each request to the runner socket |
| Source list | The sources that the app reads: the runner on the same Mac, and the hub when one is paired |
| Thin sidebar | The sidebar at its normal width of 232px |
| Full list | The sidebar grown over the window, with one band for each row |
| Band | A row of the full list: a card with three parts |
| Owner label | Who owns the next step of a thread, its text and its buttons. The thread screens spec owns it (section 5.9) |
| Workspace | The five screens at the foot of the sidebar: Agents, Machines, Usage, Repositories, Settings |
| Shared core | Code in `chat/client` with no DOM, which the web UI and the later phone UI both use |
| Gap | Data that a part needs and the wire does not give |

## 4. Rules

1. **The wire is frozen.** The shell uses the paths and events of the protocol and the runner spec only. A part that needs more is in the gap table, with a fallback (decision 0014, item 5).
2. **The main process is thin.** It holds no thread state and renders nothing. It passes requests, owns the window, the menus, the notifications, the links and the updates. All screens are web UI (decision 0010).
3. **Only the app reaches the runner.** The bridge refuses each request whose initiator is not the app origin. Agent HTML never runs with the app origin (section 5.3).
4. **One client code.** The window reads the runner and the hub with the same client code and a base URL for each (protocol section 5.11).
5. **State the phone needs goes in the shared core.** The core has no DOM and no Electron. New code in the core uses no `EventSource`. `run-stream.ts` keeps its reader until the run page of today leaves `chat/client`. Window state stays in `web/`.
6. **Base UI for each primitive.** No Radix. No new animation library: CSS transitions carry the motion.
7. **No "Loading..." text.** A list that loads shows skeleton rows in the shape of the final rows, with no layout shift.
8. **Time text has no space.** `12s`, `18m`, `2d`.
9. **The product rule.** For a behavior choice, the shell does what most comparable products do. The behavior of the app of today is not a reason.

## 5. Design

### 5.1 The parts

```text
┌──────────────────────── the shell ────────────────────────┐
│ main process                                               │
│   window · menus · notifications · links · updates        │
│   app://app/        → the web build in the bundle          │
│   app://app/runner/ ──http over socket──▶ runner          │
│ preload: a small API (notify, badge, open link, version)  │
│ window: the web UI, loaded from app://app                  │
│   shared core (chat/client): sources, list, rows, search  │
└────────────────────────────────────────────────────────────┘
          │ HTTPS + SSE (when a hub is paired)
          ▼
         hub
```

- **The main process** (`desktop/main/`). It runs in the Node that Electron bundles, because Electron has no Bun runtime. Bun runs the scripts and the build.
- **The preload** (`desktop/preload/`). It exposes one object through `contextBridge`, with five calls: show a notification, set the Dock badge, open a link outside, read the app version, and act on the update. It exposes no way to the runner: the bridge does that.
- **The window**. It loads the web build that ships inside the app, through the privileged `app` scheme. So the app works with no hub and no network (decision [0007](../../decisions/0007-the-runner-owns-its-threads.md), item 7).

### 5.2 The window

- One window. Its first size is 1512 × 945 points, the size of the mocks. Its least size is 960 × 600. The shell keeps the last size and place of the window in its own file.
- The title bar is hidden (`titleBarStyle: 'hiddenInset'`). The traffic lights sit in the top row of the sidebar, as in round 12 of the mocks. That row is the drag area.
- A second window does not exist in the first build. ⌘N makes a new thread, not a window (section 5.16).
- When the owner closes the window, the app stays in the Dock with no window, and a click on the Dock icon opens it again. This is the default of a Mac app. Question 7.5 asks whether a menu bar icon comes too.
- ⌘Q quits the app. The threads go on, because the runner is its own program.

### 5.3 The line to the runner

The window cannot open a Unix socket. So the main process serves the paths of the runner on the app origin, under the path `/runner/`, and passes each request to the socket.

1. At start, the main process registers the scheme `app` as privileged: `standard`, `secure`, `supportFetchAPI` and `stream`. It does not set `corsEnabled`. The page and the runner paths share one origin, so each fetch of the page is same-origin: no CORS header and no `OPTIONS` preflight, also for a JSON `POST` or the `Last-Event-ID` header.
2. `protocol.handle('app', handler)` takes each request of the scheme. A path under `/runner/` goes to the runner. Each other path serves a file of the web build, after a check that the path stays inside the build folder.
3. For `/runner/`, the handler checks `request.initiatorOrigin` first. It refuses (403) each request whose initiator is not exactly `app://app`. A sandboxed frame has the origin `null`, so it gets 403. A request with no initiator, which the browser started itself, gets 403 too. The check holds on one origin as well: a frame of another origin can still send a `no-cors` `POST`, and only the handler stops it.
4. The handler strips `/runner` from the path and opens `http.request({ socketPath })` to the socket of the runner, with the method, the path, the headers and the body. It passes the answer back as a stream, with no buffer, so an SSE frame reaches the window when the runner writes it.
5. The window reads the runner at the base URL `app://app/runner`. The client code is the same as for the hub.
6. The runner source reads streams with the fetch reader of `chat/client/session-stream.ts`, not with `EventSource` (rule 5).

Two rules keep agent HTML away from the app origin:

- Agent HTML renders only in a sandboxed `iframe` without `allow-same-origin`, and never as a document of `app://app`. So its origin is opaque, and the bridge refuses it. Each screen that shows agent HTML follows this rule, the screens of the thread screens spec too.
- The main process denies each `will-navigate` to an origin other than `app://app`, and opens that link in the browser. `setWindowOpenHandler` denies each new window, and opens its link in the browser.

The fallback, if the pinned Electron does not give `initiatorOrigin`: an IPC bridge through the preload, with a `MessagePort` for each stream and a check of `event.senderFrame.origin`. Issue 02 proves which one holds.

A second scheme, such as `app-runner://`, is another origin. Electron blocks it across origins unless `corsEnabled` is set, and then the handler must send `Access-Control-Allow-Origin` and answer each `OPTIONS` preflight (section 2). One origin needs none of that, with the same origin check.

A port on `127.0.0.1` is not an option. The owner picked the socket (section 6, item 2).

### 5.4 The line to the hub

- When a hub is paired, the window reads it over HTTPS at its URL, with the same client code.
- The hub is another origin than `app://app`, so it must allow that origin in its CORS answer. The pairing, the sign-in and the request headers of the hub are the sign-in spec. The shell keeps a place for the hub URL in the source list and sends nothing to it before that spec exists.
- The app joins the two lists by thread id. For a thread of its own runner, it shows the runner, not the copy (protocol section 5.8).
- With no hub, the Workspace screens that read the host API show one line: "Pair a hub to see this." (section 5.13).

### 5.5 When the runner is not there

The main process knows the state of the socket. It tells the window through the bridge: `GET app://app/runner/v1/info` answers 503 with a reason when the socket does not answer.

| State | How the shell knows it | What the window shows |
|---|---|---|
| Starting | The socket answers no connection for the first 10s after the app starts the runner | The sidebar shows skeleton rows. A line under the top row says "Starting the runner…" |
| Not running | The socket file is missing, or no connection after 10s | A banner over the list: "The runner is not running." with the button "Start the runner". The hub threads still show, marked as copies |
| Needs approval | `getLoginItemSettings` gives `requires-approval` | The banner says "Allow the runner in System Settings to run threads on this Mac." with the button "Open Login Items" |
| Restarting | An open stream drops, and the socket answers again within 30s | Each Mac row keeps its last state with a muted mark. No banner for the first 5s. After 5s, a line "Reconnecting…". Each stream starts again from its cursor (`Last-Event-ID`) |
| Version | `GET /v1/info` gives a range that does not hold the version of the app, or a request answers "update the app" | A banner: "Update the app to read this runner." or "Update the runner." The list keeps the last data, read only |

Docker Desktop shows a page of its own while its engine starts, and an error with the reason when it fails (section 2). The shell follows that: it names the state and gives one button. Tailscale shows "Loading Backend..." in its menu with no reason. No source for Codex or Claude desktop was found.

"Start the runner" calls `launchctl kickstart` for the agent through the main process. Inside a thread, the outcome of a restart (a `result` with the terminal reason `runner_restart`) is the spec of the thread screens.

### 5.6 Start at login: who installs the runner

- The runner ships inside the app bundle. Its launchd plist is in `Contents/Library/LaunchAgents`.
- On the first start, the shell calls `app.setLoginItemSettings({ openAtLogin: true, type: 'agentService', serviceName })`. macOS shows its own approval. The shell asks nothing of its own before that.
- The shell reads the status with `app.getLoginItemSettings({ type: 'agentService', serviceName })`, with the same `serviceName`. Without these options, the call reads the app itself, not the runner.
- When the status is `requires-approval`, the banner of section 5.5 shows.
- The window of the app does not open at login. ChatGPT and Docker Desktop have "open at login" off by default (section 2). Ollama is the one product found that registers itself at install. Settings has the switch "Open the app at login", off.
- Each install, update and remove of the runner is a step of the app. The owner runs no command.
- An update of the app replaces the runner binary. The shell then restarts the agent, and the runner's restart rule runs (runner spec section 5.5).
- `SMAppService` needs a signed and notarized app. A dev build without a signature runs the runner by hand (`bun run runner`), and the banner says "Not running" until then.

Not verified: that `bun build --compile` makes a runner binary that runs from the bundle under the launchd agent. Issue 03 proves it, or names the other way.

### 5.7 The thin sidebar

The thin sidebar is 232px wide. From top to bottom:

1. **The top row.** The traffic lights and the title "Threads". Under it, one muted line: "4 open · 2 new · 1 need you · 3 working". The count of threads that wait for the owner always reads "N need you", as in round 12. At its right, two icon buttons: "Show the full list" and "Hide the sidebar".
2. **The search row.** "Search" with the key `⌘K`, and an icon button "New thread" (a pen).
3. **The "Needs you" row.** A link with a count badge. It filters the list (section 5.10).
4. **The list.** Rows grouped by repository. Each group has a header with the repository mark, the name and a count, and it folds. An archived thread and a thread in the state `ended` leave the list.
5. **The foot.** One row "Workspace" with a cog icon, and the weekly quota at its right (section 5.12).

A thin row has two lines:

- Line 1: the place icon and its name ("Mac" or "Host"), the agent or the branch, then at its right the status of section 5.9.
- Line 2: the title, and a child count with a fork icon when the thread has child threads.

The place name: a row says "Mac", as in round 12, for its width. Each other place (Settings, Machines, the place chip) says "This Mac".

A click opens the thread in the main area. The selected row has a 1.5px outline at 60% of the text color.

### 5.8 The full list

"Show the full list" grows the sidebar over the window. The thread stays under it.

- The sidebar grows in width in 280ms with `cubic-bezier(0.32, 0.72, 0, 1)`. Each row keeps its place in the list. Its band opens below its two lines: `grid-template-rows` from `0fr` to `1fr` in 300ms, and the text of the band fades in over 220ms after 140ms.
- In the full list, each row is a card: a 1px border, a 6px radius, the card background, no shadow, padding 12px 12px 12px 14px, and 4px between cards. A card is 88px to 104px tall. Its height follows its content.
- The band has three parts side by side (section 5.9). The main column holds part 1. The side column is 55% of the card, in two columns of 1.75fr and 1fr with a 24px gap, for parts 2 and 3.
- Keys: ↑ and ↓ (or j and k) move a keyboard mark. Enter opens the marked row. Esc goes back to the thin sidebar. The keyboard mark is a 1.5px outline at 28% of the text color.
- A click on a card first shrinks the list, then opens the thread.
- With reduced motion, the list and the bands change with no transition.

### 5.9 The row: three parts

**Part 1: the task and its latest event.** An icon, a bold label with an age, and the latest event, at most 2 lines. The label and the thin row status come from the state name:

| State name | Thin row status | Band label |
|---|---|---|
| `running` | A ring and the age: "4m" | "Working 4m" |
| `waiting` | "Approval 22m" | "Waiting 22m" |
| `failed` | "Failed" | "Stopped 1d" |
| `idle` | The age of the last entry: "3h" | The age of the last entry: "3h" |
| `ended` | The row leaves the list | "Ended 2d", where the thread shows: in the palette, and from a link |

"Stopped" for a failed turn is the label of round 12 (`ageLabel` in `proto12.js`). Round 12 also has the labels "Fixing 2m", "Ready 1d", "Merged 3h" and "Denied", and the status "Question 4m". They need pull request data, the last answer of the owner, or a question from the agent. The summary gives none of them. They are gaps, hidden in the first build (section 5.24).

**Part 2: the work produced.**

- One line for each kind: "3 files not committed +42 −8", "2 commits to push on fix/login".
- With 1 pull request, one line for it: "#214 Agent fixing e2e".
- With 2 or more pull requests, one summary line: "5 PRs · 2 merged · 1 failing · 1 checking · 1 ready".
- Under the summary line, one chip for each pull request: an icon and the number, with a ring while the agent fixes it.
- With nothing: "No changes yet".

**Part 3: the next action and its owner.** A label that names who acts, a line of text, and at most two buttons. They come from the owner label of the thread screens spec: one pure function, `ownerOf` in `chat/client`, and one table (`docs/specs/thread-screens/spec.md`, section 5.8). The thread screens issue `04-owner-label.md` builds it. The shell draws its output, and copies neither the function nor the table. Its texts and buttons follow `nextOf` of round 12: "Ask to fix #33" with "Open", "Merge #214" while the agent works, "Merge when green" while CI runs.

In the first build, the shell shows the cases of that table that the wire gives, and hides the rest:

| Case of the owner label | First build |
|---|---|
| An approval card is open: Approve, Deny | Shown. The card comes from the log of the thread (section 5.10) |
| A question card is open: one button for each choice | Hidden: the question gap. The next case that holds shows |
| The turn failed, and a pull request has a failed check that no agent fixes: "Ask to fix #33", "Open" | Hidden: the pull request gap. The row shows the next case |
| The turn failed: "The run failed", "Ask to fix" | Shown. "Ask to fix" sends `message.send` |
| The owner denied the last card: "Stopped" | Hidden: it needs the last answer of the owner. The row shows the next case |
| A turn runs: "Agent working", "Nothing for you yet" | Shown, with no button |
| "Agent fixing", a failed check that waits on the owner, "Ready for you", "Waiting for CI", and the buttons "Merge #n" and "Merge when green" | Hidden: the pull request gap |
| Else: "Done", "Nothing left to do" | Shown |

Issue 04 builds the band model around `ownerOf`: the band label with its age (part 1) and the lines of part 2. It imports `ownerOf` and does not build it again.

### 5.10 Needs you

- The row "Needs you" shows the number of threads with the "needs you" mark. The number is the same in the summary line of the top row and in the Dock badge.
- A click filters the list (thin and full) to those threads, as a view with the empty text "Nothing needs you." A second click, or Esc, clears the filter.
- For each row in the filter, the shared core opens `GET /v1/threads/:thread/events?tail=0`, which reads the last turn (section 2). It reads the open approval, its id and its options from it.
- A thread in the filter shows its part 3 with its buttons in place. An approval answers with `approval.answer`. "Ask to fix" on a failed turn sends `message.send`. The buttons that need a gap ("Ask to fix #n", "Merge #n", "Merge when green") are hidden until their data exists.

The needs-you sidebar spec decided which threads need the owner, and why. It had four needs: Answer, Offer, Failed and New host.

- Answer maps to the approval case of the owner label, and Failed to the failed turn case.
- Offer (a passed run that offers a next step) and New host (a host that the sandbox refused) come from tables of the host of today, not from the wire. The first build of the shell drops them as reasons of a row. A host thread whose summary has the "needs you" mark still shows in the filter, with the case of the owner label that holds. The spec of the hub copy can bring them back (section 5.24).

### 5.11 Search and the palette

- ⌘K opens the palette. Codex opens its command menu on ⌘K, and Slack starts a search on ⌘K (section 2).
- The palette has three groups: "Go to" (Full list of threads, Needs you, New thread, Agents, Machines, Usage, Repositories, Settings), then threads, then agents. It shows at most 12 items. ↑ and ↓ move, Enter opens, Esc closes.
- The search is over the summaries that the app holds: the title, the repository, the branch and the agent. It runs in the shared core, with no request.
- A search of the text inside the logs is a gap (section 5.24).

### 5.12 The Workspace row and the quota

- The foot row "Workspace" opens the last Workspace screen that the owner used, or Agents the first time.
- At its right, in the same row, a bar and the text "41% of week". Its title (hover text): "Weekly quota: 41% used. It resets Thu 09:00."
- In the first build, the bar reads the host: `GET /api/usage`, window `seven_day`, each 30s, as the ring of today. With no hub, the bar does not show. The quota of the Mac account is a gap.

A Workspace screen replaces the thread list with a section sidebar:

- A row "‹ Threads" with the open count, which goes back to the list.
- The group "Workspace" with the five screens. Each shows a short meta at its right: Agents "2 running", Machines a dot for each machine, Usage "41% of week", Repositories a count, Settings the version ("v0.2.0").
- A foot line with the state of the hub: "Hub online v0.2.0", or "No hub".

Question 7.4 asks if the screens take the full width instead.

### 5.13 The Workspace screens

The screens hold the level of detail of round 12 of the mocks. Their data:

| Screen | What it shows | Where the data comes from |
|---|---|---|
| Agents | The agents grouped as Running, Idle and Not set up yet. The cost of the week. "Start a run". An agent page with the tabs Runs, Store and Source, and Pause or Resume | The host API of today (`/api/agents`, `/api/runs`). Not the thread protocol. With no hub: "Pair a hub to see this." |
| Machines | A card for each machine: This Mac (runner, git worktrees), Host (hub and runner, Podman sandboxes), and each other paired Mac with its last time seen. Each card: live runs out of the limit, CPU, memory, disk, "Pause new runs". "Pair a machine" | This Mac: `GET /v1/info` of the runner. Host: the host API (`/api/machine`). The list of runners on the hub and the numbers of a Mac are gaps |
| Usage | Meters for the 5-hour window and the week of the plan, the API spend of the week out of its budgets, runs per day, API spend by agent | The host API (`/api/usage`). The Mac account is a gap |
| Repositories | A table: repository, "New threads run on" (This Mac or Host), image (Ready, Building), open count, and the default mode. "Add a repository" | The open count: the summaries. The image: the host API. "New threads run on" and the default mode: settings of the app in the shared core (section 5.14) |
| Settings | Section 5.14 below | |

The "Open" action of a repository row goes back to the full list and scrolls to that group with a short flash.

### 5.14 The settings screens

The shell owns these screens. The thread screens own the mode pick inside a thread. The runner spec (section 8) gives the screens of the keep-awake, "resume a cut turn" and the default mode to "the screens of a thread". That row of the runner spec needs the same change. This spec does not edit the runner spec.

| Group | Setting | Values | Where it lives |
|---|---|---|---|
| General | Theme | Light, Dark, System (the default) | Local: the key `theme` of today |
| General | Where a new thread runs | This Mac (the default with no hub), Host | The shared core settings, stored by the app |
| General | Open the app at login | Off (the default) | The main process (`setLoginItemSettings` of the app, not of the runner) |
| This Mac | Keep the Mac awake while a turn runs | Off, On power only (the default), Also on battery | The runner (question 7.1) |
| This Mac | Resume a cut turn after a restart | On (the default) | The runner (question 7.1) |
| Repository | Resume a cut turn: an override | Use the default, On, Off | The runner (question 7.1) |
| Repository | Default mode for new threads | "The default of the provider", then the modes of the driver | The shared core settings, stored by the app. The app sends the mode with `thread.create`. The list of modes of a driver is a gap: until it exists, the pick holds only "The default of the provider", and the app sends no mode |
| Notifications | Alert on this Mac when a thread needs you | On (the default) | Local, read by the main process |
| Notifications | Alert on this Mac when a turn ends | Only when the app is in the background (the default), Always, Never | Local, read by the main process |
| Notifications | Push to the phone, push when a thread ends, mail a daily digest | As today | The host API of today |
| Approvals | Ask before a push or a pull request | As today | The host API. It holds for host runs only. A Mac thread runs in the mode of its provider (runner rule 5) |
| Shortcut | Global shortcut | Off (the default), a key the owner picks | The main process (question 7.3). When the register call gives `false`, the line "This key is in use by another app." shows under the key picker, and the setting stays off |

The "This Mac" group shows only when the runner answers. The per-repository rows sit on the repository page of the Repositories screen.

Decision [0013](../../decisions/0013-product-scope.md) cuts themes and a large settings screen from the first build. This list keeps to the switches that the runner spec and the shell need, plus the light and dark switch.

### 5.15 What this spec replaces and keeps

| Earlier spec | Part | This spec |
|---|---|---|
| App shape (2026-12-15) | Two sidebar views, Threads and Dashboard, with a swap row at the foot | Replaced by the "Workspace" foot row and the section sidebar (section 5.12) |
| App shape | The chord G then D to swap the views | Replaced: ⌘K and the palette "Go to" group, and ⌘, for Settings |
| App shape | The app opens on a new thread | Kept. Codex, ChatGPT and Claude desktop open on a new chat |
| App shape | The search row with its key, skeleton rows, ages with no space | Kept |
| App shape | The six dashboard screens (Home, Runs, Known issues, Schedule, Machine, Usage) | Replaced by the five Workspace screens. Runs, Known issues and Schedule stay reachable from the palette and an agent page. The routes are in the table below |
| Needs you sidebar (2026-12-16) | Sections Needs you, Working, Snoozed, Settled | Replaced by groups by repository, the "Needs you" filter and part 3 of a row. Archived and ended threads leave the list |
| Needs you sidebar | The needs Answer, Offer, Failed and New host | Answer and Failed map to cases of the owner label. Offer and New host are dropped in the first build (section 5.10) |
| Needs you sidebar | The hover card | Replaced by the band of the full list, which shows the same words |
| Needs you sidebar | The ⋯ menu and the right-click menu: rename, copy a link, snooze, dismiss | Kept on both the thin row and the band (section 5.17). Snooze and dismiss write to the host API for a host thread. For a Mac thread they wait on the wire (gap) |
| Needs you sidebar | Generated titles and repository marks | Kept. The title comes from the summary. The mark is drawn from the repository of the place |

Each route of `web/src/router.tsx` today, and what the shell does with it:

| Route | Today | This spec |
|---|---|---|
| `/` | The new thread page | Kept. The app opens on it |
| `/threads/$threadId` | A thread | Kept. A link into a thread opens it (section 5.19) |
| `/overview` | Home: agents, the schedule, tickets, findings | Moved to `/agents`, the Agents screen. The old route sends the owner there |
| `/agents/$agentId` | An agent page | Kept, as the agent page of the Agents screen |
| `/runs` | The list of runs | Kept. The palette and an agent page reach it |
| `/runs/$runId` | The run page of a host run | Kept. Host runs keep it until the host runner moves to the thread protocol (decision 0014, item 4) |
| `/known-issues` | Known issues | Kept. The palette and an agent page reach it |
| `/tickets` | Tickets | Kept. The palette reaches it |
| `/schedule` | The schedule | Kept. The palette and an agent page reach it |
| `/machine` | The machine of the host | Moved to `/machines`, the Machines screen. The old route sends the owner there |
| `/usage` | Usage | Kept, as the Usage screen |
| `/settings` | Settings | Kept, as the Settings screen |
| `/repositories/$owner/$name` | A repository profile | Kept, as the repository page of the Repositories screen |
| `/approve/$runId` | The approval page of a host run, outside the shell | Kept, outside the shell, as today |

The new routes are `/agents`, `/machines` and `/repositories`, one for each Workspace screen that has none today.

### 5.16 The keyboard map

| Key | Action | Where | Products with the same key |
|---|---|---|---|
| ⌘K | Open the palette | Anywhere | Codex (command menu), Slack (start a search) |
| ⌘N | New thread | Anywhere | Codex, Slack (new message) |
| ⌘, | Open Settings | Anywhere | Codex, Slack, GitHub Desktop |
| ⌘B | Hide or show the sidebar | Anywhere | Codex |
| ⌘⇧L | Show or hide the full list | Anywhere | No product found. A pick of this draft |
| ⌘⇧] and ⌘⇧[ | Next and previous thread in the list | Anywhere | Codex |
| ⌘⌥A | Show the "Needs you" filter | Anywhere | Codex: the next chat that needs attention. ChatGPT takes ⌘⇧N for a temporary chat, so this spec does not use ⌘⇧N |
| ⌘/ | Show the list of keys | Anywhere | Codex |
| ↑ ↓ | Move the keyboard mark | Full list, palette | All |
| j k | Move the keyboard mark | Full list | No product found. A pick of this draft |
| Enter | Open the marked row | Full list, palette | All |
| Esc | Close the top layer: dialog, menu, palette, full list, Workspace screen, in that order | Anywhere | All |

- One-key keys (j, k) work only outside a text field and with no layer open (`isShortcut` of today).
- The composer keys (Enter to send) are the spec of the thread screens.
- One table in `web/` holds the map. The menus, the key list (⌘/) and the palette read it.

### 5.17 Menus

- **The app menu.** About, Check for updates, Settings… (⌘,), Hide, Quit (⌘Q).
- **File.** New thread (⌘N), Close window (⌘W).
- **Edit.** The standard roles: undo, redo, cut, copy, paste, select all.
- **View.** Hide the sidebar (⌘B), Full list (⌘⇧L), Needs you (⌘⌥A), Reload (only in a dev build), Toggle developer tools (only in a dev build), Actual size, Zoom in, Zoom out.
- **Go.** Next thread, Previous thread, the five Workspace screens.
- **Window** and **Help**, with the standard roles. Help opens the key list.
- **A row menu** (⋯ and right-click on a row or a band): Open, Rename, Copy link, Archive (`thread.update` with `archived`), Delete (`thread.delete`, after a confirm dialog). Snooze and Dismiss as section 5.15 says.
- **The Dock menu.** New thread, and the threads that need the owner, at most 5.

The menus are web menus (Base UI `Menu`) inside the window, except the app menu bar and the Dock menu, which the main process builds.

### 5.18 Desktop notifications

- An alert shows when a thread gets the "needs you" mark: an approval or a failure. A question from the agent joins them when the drivers spec adds it (section 5.24). The alert does not show when the window has focus and that thread is open.
- An alert shows when a turn ends (the state name goes from `running` to `idle`) only when the app is not in front. Codex has the same choice (never, in the background, always) and ChatGPT alerts in the background. The default is a pick of this draft. Question 7.2 asks.
- The alert text: the title of the thread, then one line ("Wants to push to main", "Failed", "Done").
- A click on an alert opens the window on that thread.
- The Dock badge is the "needs you" count. No badge at 0.
- The window decides when to alert, from the summary stream of the shared core. It asks the main process to show it through the preload. The main process shows it with the Electron `Notification`.
- With the app quit, no Mac alert shows. Push to the phone is the hub's (the spec of the hub copy).

### 5.19 Links into a thread

- The shell registers one scheme. Its name is the name of the app, which waits on the task of the final name (decision 0014, item 7). Until then, the code holds the name in one constant.
- On macOS, the scheme works only when it is in the `Info.plist` of the app, so only in a package (section 2). A dev build opens a link only while it runs.
- Forms, as in Claude and Codex: `<scheme>://threads/<thread id>` opens a thread. `<scheme>://threads/new` opens a new thread. `<scheme>://settings` opens Settings. Nothing else.
- The main process reads the link, checks that the id has the shape of a thread id, and tells the window to go there. A link never runs a command and never fills the composer. The GitHub Desktop bug of 2017 came from a link that did more than open a place (section 2).
- A link to a thread that the app does not know opens the list with the line "No such thread on this Mac or the hub."
- The web UI keeps its route `/threads/$threadId`, so the same path works in a browser.

### 5.20 Light and dark

The shell uses the Graphite tokens of the base page of round 4 of the mocks. Round 12 uses the same tokens with no change. The tokens are CSS variables on `:root` with the light values.

| Token | Light | Dark |
|---|---|---|
| `--page` | `oklch(0.975 0 0)` | `oklch(0.115 0 0)` |
| `--bg` | white | `oklch(0.145 0 0)` |
| `--card` | white | `oklch(0.185 0 0)` |
| `--fg` | `oklch(0.145 0 0)` | `oklch(0.985 0 0)` |
| `--border` | `oklch(0.922 0 0)` | white at 10% |
| `--sidebar` | `oklch(0.985 0 0)` | `oklch(0.17 0 0)` |
| `--live` (working) | `oklch(0.5 0.15 255)` | `oklch(0.8 0.11 250)` |
| `--attn` (needs you) | `oklch(0.52 0.11 80)` | `oklch(0.87 0.13 92)` |
| `--pass` | `oklch(0.56 0.12 155)` | `oklch(0.74 0.12 155)` |
| `--fail` | `oklch(0.55 0.21 27)` | `oklch(0.72 0.17 22)` |
| `--r`, `--r-lg` | 8px, 14px | the same |

- One switch sets the scheme: the class `dark` on the root element, which `web/src/lib/theme.ts` toggles today from the theme setting and, for System, from `prefers-color-scheme`. The dark values apply under `.dark`. The base page of the mocks uses a `data-scheme` attribute in its place. The shell keeps the one class.
- The main process sets `nativeTheme.themeSource` to the same theme value (`system`, `light` or `dark`), so the menus and the title area match the window.
- The window background color of the main process is `--page` of the scheme, so no white flash shows before the web UI paints.

### 5.21 Packaging and updates

The UI build needs only this much:

- A dev command, `bun run desktop`, builds the web UI and starts Electron on it, with no signature.
- A package command makes an unsigned `.app` for a local test.
- The update: the app downloads an update in the background and shows "Restart to update" in the app menu and in a quiet row at the foot of the sidebar. A restart applies it. Claude desktop, Ollama and Slack do this (section 2).
- The signature, the notarization, the feed of updates and the release job are out of the UI build (section 10). They need the Apple Developer account of the owner (99 USD each year, decision [0009](../../decisions/0009-the-phone-app.md)).

### 5.22 The shared core and the local state

Decision 0008 shares the protocol and the stream state with the later phone UI. This spec adds to `chat/client`:

| Shared core (`chat/client`) | Why the phone needs it |
|---|---|
| The source list: each source, its base URL, its kind and version from `/v1/info`, its connection state | The phone reads the hub as one source |
| The joined thread list: the summaries of all sources, joined by id, the runner before the copy | The phone shows the same list |
| The "needs you" count and the filter | The phone shows the same count, and push opens the same view |
| The seen mark: the larger of the two sources, and "new" from it | The phone and the Mac must agree on what is new |
| The band model: the label with its age (part 1) and the lines of part 2. Part 3 is `ownerOf` of the thread screens spec | The phone shows the same parts in a narrow form |
| The search over the summaries | The phone has the same search |
| The settings of the app that are not about one device: where a new thread runs, and the default mode of each repository | The same choices on the phone |

Local state, in `web/` or `desktop/` only:

| Local state | Where |
|---|---|
| The size and place of the window, the start-at-login switch, the global shortcut | `desktop/` |
| The sidebar width, hidden or shown, thin or full, and the folded repository groups | `web/`, per device |
| The keyboard mark, the open palette, the last Workspace screen | `web/` |
| The theme, the notification switches of this Mac | `web/`, read by `desktop/` through the preload |

### 5.23 Where each part gets its data

Each part maps to a wire path or event, a runner call, the host API of today, or local state. A part with no source is a gap (section 5.24).

| Part | Source |
|---|---|
| The list of rows | `GET /v1/threads` and `GET /v1/threads/events` of each source (wire) |
| Grouping by repository | The place in the summary (wire) |
| Thin row line 1: place, agent, status | The runner and the place, the provider and model, the state name, the time of the last entry (wire). "Question 4m": gap |
| Thin row line 2: title, child count | The title, and the count of summaries whose parent is this thread (wire) |
| Archived and ended threads leave the list | The archived mark and the state name `ended` (wire) |
| Top line: open, new, need you, working | Open: not archived and not `ended`. Need you: the mark. Working: the state name `running`. New: the last `seq` against the seen mark (gap: the summary has no seen mark) |
| Part 1: label | The state name, through the table of section 5.9 (wire). Its age: the time the state began (gap). Fallback: the time of the last entry. "Fixing", "Ready", "Merged", "Denied": gap |
| Part 1: latest event | Gap. Fallback: the title on 2 lines |
| Part 2: work produced | Gap. Fallback: the part is empty. "No changes yet" is not shown |
| Part 3: owner, label, text | `ownerOf` (thread screens spec) from the state name, the mark and, for a row with the mark, the open approval (wire) |
| Part 3: Approve and Deny | `GET /v1/threads/:thread/events?tail=0`, opened only for rows with the "needs you" mark. The answer: `POST /v1/threads/:thread/commands` with `approval.answer` (wire) |
| Part 3: "Ask to fix" on a failed turn | `message.send` (wire) |
| Part 3: a question and its buttons | Gap |
| Part 3: "Agent fixing", "Ready for you", "Waiting for CI", "Merge #n", "Merge when green", "Ask to fix #n" | Gap |
| Needs you count, filter and Dock badge | The "needs you" mark (wire) |
| Seen: a row is no longer new | `PUT /v1/threads/:thread/seen` when the thread opens (wire) |
| Search | The summaries in the shared core (local). Log text: gap |
| Row menu: rename, archive, delete | `thread.update`, `thread.delete` (wire) |
| Row menu: snooze, dismiss | Host API for a host thread. Gap for a Mac thread |
| Runner states | The socket state in the main process (local), `GET /v1/info` (wire), `getLoginItemSettings` (local) |
| Weekly quota | `GET /api/usage` of the host (host API). The Mac account: gap |
| Agents, Usage screens | The host API of today |
| Machines: This Mac | `GET /v1/info` of the runner (wire) |
| Machines: other Macs, CPU, memory, disk | Gap. Host card: `/api/machine` (host API) |
| Repositories: open count | The summaries (wire). Image: host API |
| Settings: keep-awake, resume a cut turn | Gap (question 7.1) |
| Settings: default mode of a repository | The shared core settings (local), sent with `thread.create` (wire). The list of modes: gap |
| Settings: theme, notifications on this Mac, open at login, shortcut | Local |
| Notifications | The summary stream (wire), shown by the main process (local) |
| Links into a thread | The main process (local). The scheme waits on the name task |
| Updates | The main process (local) |
| Window, menus, keys | Local |

### 5.24 The gaps

The wire is frozen. Each gap below is not in the protocol or the runner spec. Each has a fallback, so the UI build does not wait. The UI build draws each gap part with a fake source in tests, so its layout is real.

| Gap | Parts | Fallback in the first build | Where it could come from |
|---|---|---|---|
| The latest event as one line in the summary | Part 1 | The title on 2 lines | A field of the summary, through the protocol spec |
| The time the state began | Part 1 age, thin row status | The time of the last entry | A field of the summary, through the protocol spec |
| The seen mark in the summary | "New" count, bold rows | No "new" count. Bold only after a seen write in this session | A field of the summary, through the protocol spec |
| A question from the agent and its answer | Part 3, the status "Question 4m", the alert "Asks a question" | Hidden. The thread shows the last text | The drivers spec (protocol question 6) |
| Pull requests of a thread, their checks, and who fixes them | Part 2, the cases of part 3 that need them, the labels "Fixing", "Ready" and "Merged" | Hidden | A summary field, or an event of the spec of the drivers or the hub copy |
| The last answer of the owner to a card | The label "Denied", the case "Stopped" of the owner label | The next case of the owner label that holds | A field of the summary, through the protocol spec |
| Files not committed and commits to push | Part 2 | Hidden | The runner reads git in the place. Protocol spec |
| Offer and New host as reasons of the "needs you" mark | Part 3, the filter | Dropped. The mark alone puts a host thread in the filter | The spec of the hub copy |
| The quota of the Mac account | Quota bar, Usage | The host week only | A Mac quota event, through the drivers spec. Today `rate_limit.sample` is a host event |
| The list of runners on the hub, and the numbers of a Mac | Machines | This Mac and Host only | The spec of the hub copy |
| A search of log text | Search | Titles, repositories, branches, agents only | A path of a source, through the protocol spec |
| Snooze and dismiss for a Mac thread | Row menu | Hidden for a Mac thread | The protocol spec |
| Runner settings: keep-awake, resume a cut turn | Settings | The screens show, and their switches are off and read "Needs a newer runner" | Question 7.1 |
| The list of modes of a driver | The default mode of a repository | Only "The default of the provider". The app sends no mode | The drivers spec, through the protocol spec |
| The name of the link scheme | Links | A placeholder constant | The task of the final name (decision 0014, item 7) |

## 6. Decisions

The owner decided items 1 and 2 on 2026-12-20, for this build. This spec records them. The runner spec still lists them as its open questions 7.1 and 7.2. A change to the runner spec closes them. This spec does not edit the runner spec.

1. The runner is its own program, started at login as a launchd agent.
2. The app reaches the runner over a Unix socket of mode `0600`. The main process passes the requests of the window.

Items 3 to 12 are each a reversible pick of this draft under the product rule. The owner may change each one.

3. **The bridge is a path of the app origin with an origin check, not IPC and not a second scheme.** It keeps one client code and a base URL for each source (protocol section 5.11), and the fetch stream works as it is. A second scheme is another origin, which needs `corsEnabled`, CORS headers and an answer to each preflight (section 5.3). The IPC bridge is the fallback. No product data. This is a security choice, and the origin check is what makes it hold.
4. **The web UI loads from inside the app, not from the hub.** The app must work with no hub (decision 0007, item 7).
5. **The app registers the runner at first start, through `SMAppService`.** The three products found (Docker Desktop, Tailscale, Ollama) each install their service from the app and show an approval of macOS.
6. **The window does not open at login.** ChatGPT and Docker Desktop have it off by default. Ollama is the exception.
7. **Closing the window keeps the app in the Dock.** The Mac default, and Claude desktop runs with no window. ChatGPT offers the Dock or the menu bar. Question 7.5 asks about a menu bar icon.
8. **⌘K, ⌘N, ⌘,, ⌘B and ⌘⌥A** as Codex, Slack and GitHub Desktop have them. ⌘⇧L and j/k have no product behind them.
9. **The link forms of Claude and Codex**: one path to open a thread, one for a new thread, one for Settings. A link only opens a place.
10. **An update downloads by itself and applies at restart.** Claude desktop, Ollama and Slack do this.
11. **Notifications on "needs you" by default, and on a turn end only in the background.** Question 7.2 asks.
12. **The app opens on a new thread.** Kept from the app shape spec. Codex, ChatGPT and Claude desktop do this.

## 7. Open questions

Each one has a recommendation. The spec is written with it in place. The same questions, in the shape of the review page, are in the questions file of this build.

1. **Where do the runner settings live?** The keep-awake and "resume a cut turn" (with its override for each repository) have no path on the wire. A) A settings path on the runner, added through the protocol spec. B) A file in the data folder of the runner, which the main process writes and the runner watches. C) Both: the file now, the path later. Recommendation: A. T3 Code keeps these settings on its server and serves them to its client (runner spec section 2). The phone can then read them through the hub. B works only on the Mac and only from the shell. No data on the cost of either. The default mode of a repository is not part of this question: the app stores it and sends it with `thread.create` (section 5.14).
2. **Which events alert on the Mac by default?** A) "Needs you" only. B) "Needs you", plus a turn end while the app is in the background. C) Each turn end and each "needs you". Recommendation: B. Codex offers the background choice for a turn end and keeps approvals on their own switch. ChatGPT alerts when a reply ends in the background. No source gives the default of any product.
3. **Does the app have a global shortcut by default?** Decision 0010 names one. A) Off, with a key picker in Settings. B) On, Option+Space, shows the window on a new thread. C) On, a key no other app takes. Recommendation: A. Claude and ChatGPT both use Option+Space, so a default would clash on the Mac of a person with either. The setup page of Claude asks the user to turn the shortcut on. Electron fails with no sign when another app holds a key, so a default key could stay dead with no sign. With A, the picker shows "This key is in use by another app." (section 5.14).
4. **Do the Workspace screens keep a section sidebar, or take the full width?** Round 12 of the mocks has a demo switch for both. A) A section sidebar of the five screens. B) Full width with a back button. Recommendation: A. It is the default of the mocks, and the open count stays in view. No product source was read for either form.
5. **Does the app add a menu bar icon?** A) No, the Dock only. B) A menu bar icon with the "needs you" count and the threads that need the owner. C) A setting with the Dock, the menu bar, or both, as ChatGPT. Recommendation: A for the first build. The Dock badge and the Dock menu give the count and the threads. No source covers the close behavior of most products. B or C can come later with no change to the rest.

## 8. Waves

No time is given: no measured base exists for one.

| Issue | What it builds | Open question that can change it |
|---|---|---|
| [01](issues/01-electron-shell.md) | The shell: main process, window, `app://app` load of the web build, navigation lock, preload, Chrome tools attach | None |
| [02](issues/02-runner-bridge.md) | The bridge: `app://app/runner/` to the socket, the origin check, the stream with no buffer | None |
| [03](issues/03-runner-states-and-login.md) | The runner states, the banner, and the launchd agent through `SMAppService` | None |
| [04](issues/04-shared-thread-list.md) | The shared core: the source list, the joined list, the "needs you" count, the band model around `ownerOf`, the search | None |
| [05](issues/05-thin-sidebar.md) | The thin sidebar: the top row, search row, "Needs you" row, groups by repository, thin rows, the foot, the routes | None |
| [06](issues/06-full-list.md) | The full list: the grow in 280ms, the bands, the three parts, the keyboard mark | None |
| [07](issues/07-needs-you-filter.md) | The "Needs you" filter and the answer of an approval in place | None |
| [08](issues/08-palette.md) | The palette and the search | None |
| [09](issues/09-workspace.md) | The Workspace row, the quota, the section sidebar and the five screens | Question 7.4 |
| [10](issues/10-settings.md) | The settings screens, with the runner group behind a port and a fake | Question 7.1, 7.3 |
| [11](issues/11-keys-and-menus.md) | The keyboard map, the app menu, the row menu, the Dock menu | None |
| [12](issues/12-notifications.md) | The alerts and the Dock badge | Question 7.2 |
| [13](issues/13-thread-links.md) | Links into a thread, with the scheme in one constant | None. The name waits on the name task |
| [14](issues/14-local-package-and-update-row.md) | The dev command, the unsigned package, the "Restart to update" row | None |

These parts wait:

| Part | It waits for |
|---|---|
| The runner group of Settings, wired to the runner | Question 7.1, then the protocol spec or the runner build |
| Part 2 of a band, and the gap cases of part 3 | The gap table (section 5.24) |
| The sign-in and the requests to the hub | The sign-in spec |
| The signature, the notarization, the feed of updates and the release job | The Apple Developer account of the owner, and a spec of the release |
| The name of the link scheme and the id of the app | The task of the final name |

The thread screens issue `04-owner-label.md` has no dependency. It runs in wave 1 beside issue 01.

| Wave | Issues |
|---|---|
| 1 | 01 (the shell). The thread screens issue 04 (the owner label) runs beside it |
| 2 | 02 (the bridge, on 01), 04 (the shared core, on the thread screens issue 04) |
| 3 | 03 (on 02), 05 (the thin sidebar, on 04), 08 (the palette, on 04) |
| 4 | 06 (on 05 and the thread screens issue 04), 07 (on 02, 05 and the thread screens issue 04), 09 (on 05), 12 (on 02 and 04), 14 (on 01 and 05) |
| 5 | 10 (on 09), 11 (on 05 and 06), 13 (on 01 and 14) |

## 9. Done when

1. The shell opens on a Mac with the runner of the runner build and shows its threads, with no hub.
2. A test sends a request from a sandboxed frame in the window to `app://app/runner/v1/info` and gets 403.
3. A `POST` with a JSON body from the page to `app://app/runner/v1/threads/:thread/commands` gets a 2xx, with no CORS error.
4. A test stops the runner and starts it again. The window shows "Reconnecting…" after 5s and then the threads, and each stream goes on from its cursor.
5. The full list grows in 280ms. A recording at 60 frames per second shows each row in its place in each frame.
6. The band model gives the label of each state name of section 5.9, and part 3 shows each case of `ownerOf` that section 5.9 marks as shown.
7. An approval answered from the "Needs you" filter reaches the runner as one `approval.answer`.
8. Each row of section 5.23 is built, or shows its fallback.
9. `bun preflight` passes.

## 10. Out of scope

- Everything inside a thread: the turns, the composer, the cards, the right panel, the new thread flow, the trust step, the outcome of a restart: the spec of the thread screens.
- The owner label function and its table: the spec of the thread screens.
- The phone home list and the phone thread screen: the spec of the thread screens holds their rules, as input to the later phone app spec (decision 0014, item 1). That spec owns the shell of the phone app. This spec only puts the shared state in the core.
- The sign-in, the pairing of a Mac and the requests to the hub: the sign-in spec.
- The signature, the notarization, the feed of updates and the release job of the app.
- The final name, the app id and the link scheme name: the task of the final name.
- A second window, a tray-only mode, and Windows or Linux builds.
- A change to the wire: the protocol spec.
- A change to the runner spec: section 6 and section 5.14 name the two changes it needs.
