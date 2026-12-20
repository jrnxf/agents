# Spec: the desktop shell

Status: a draft. The owner's review of it is open. Section 6 holds the picks that this draft makes. Section 7 holds the questions that are open. The spec is written with the recommended answer of each question in place. Each issue file in `issues/` names the question that can change it.
Date: 2026-12-20.

This is one of the eight specs for threads that a person drives (decision [0014](../../decisions/0014-thread-system-plan.md), decision 1). It builds on [the thread protocol](../thread-protocol/spec.md) and [the runner](../runner/spec.md). The screens inside a thread are the spec of the thread screens (`docs/specs/thread-screens/spec.md`). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Decision [0010](../../decisions/0010-a-thin-electron-shell.md) says that the Mac app is a thin Electron shell around the one web UI. This spec makes the shell exact. It covers the main process, the window, the line from the window to the runner on the same Mac, the sidebar around the threads, the Workspace screens, the keys, the menus, the notifications, the links into a thread, and the look in light and dark.

The build of this spec adds the folder `desktop/` (the main process and the preload) and the screens of the shell in `web/`. It adds the state that the phone can reuse to `chat/client` (decision [0008](../../decisions/0008-two-uis-on-one-core.md)). It changes no wire: a part that needs data the wire does not give is a gap in section 5.24 (decision 0014, decision 5).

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
| The runner serves the paths of protocol section 5.11 on the same Mac, over a Unix socket of mode `0600`. The main process of the shell passes the requests of the window on | The decisions of the state of this build, which settle runner questions 7.1 and 7.2. [The runner spec](../runner/spec.md), section 5.7 |
| The runner is its own program, started at login as a launchd agent | The same decisions. Runner question 7.1 |
| A summary holds the id, the runner, the title, the state name, a "needs you" mark, the place (repository, branch, folder), the provider, the model, the parent, the times of the first and the last entry, the last `seq` and the archived mark. The hub adds the line of the owner and the mailbox count | [Protocol](../thread-protocol/spec.md) sections 5.1 and 5.8 |
| The seen mark is a `seq` that only grows. Each source stores it with `PUT /v1/threads/:thread/seen`. The summary does not carry it | Protocol section 5.8 |
| `GET /v1/info` gives the kind of a source, its id, its name, and the lowest and highest version it speaks. A source that does not speak the version of the app answers "update the app" or "update the server" | Protocol section 5.10 |
| The host events include `rate_limit.sample` | Protocol section 5.2 |
| The runner writes a `runner_restart_*` notice into the log of a thread at a restart: `resume`, `cancel`, `approval`, `limit`, `setting`, `no_session` | [Runner spec](../runner/spec.md) section 5.5 |
| The keep-awake setting has three values: off, on power only (the default), and also on battery | Runner spec section 5.6 and section 6, item 3 |
| The setting "resume a cut turn" is on by default, with an override for each repository. Each driver lists its modes, and the app can set a default mode for each repository | Runner spec section 6, items 1 and 4 |
| `chat/client/session-stream.ts` reads a stream with `fetch` and a body reader. `chat/client/run-stream.ts` reads with `EventSource` | The code |
| A key check (`isShortcut`), a two-key chord (`chord`), a text-field check (`isTextTarget`) and an open-layer check (`openLayer`) exist | `web/src/lib/shortcut.ts` |
| The theme is `system`, `light` or `dark`, stored under the key `theme` | `web/src/lib/theme.ts` |
| The week of the plan comes from the host API today: `GET /api/usage`, window `seven_day`, read each 30s | `web/src/api/queries.ts` (`usageQuery`), `web/src/routes/usage.tsx` |
| `protocol.handle(scheme, handler)` serves a custom scheme from the main process. Its request carries `initiatorOrigin`, the origin that made it. A sandboxed frame has an opaque origin (`null`) | [Electron `protocol`](https://www.electronjs.org/docs/latest/api/protocol), read through Context7 |
| `protocol.registerSchemesAsPrivileged` takes `standard`, `secure`, `supportFetchAPI` and `stream` | The same page |
| On macOS, `app.setLoginItemSettings({ type: 'agentService', serviceName })` registers a launchd agent through `SMAppService`. Its plist must be in `Contents/Library/LaunchAgents` of the app. `getLoginItemSettings` gives `not-registered`, `enabled`, `requires-approval` or `not-found` | [Electron `app`](https://www.electronjs.org/docs/latest/api/app), read through Context7 |
| An IPC handler must check `event.senderFrame.origin` at once | [Electron security](https://www.electronjs.org/docs/latest/tutorial/security), read through Context7 |
| Codex: a turn-end alert can be never, only in the background, or always. Approval and question alerts each have an on/off. The defaults are not stated | [learn.chatgpt.com/docs/notifications.md](https://learn.chatgpt.com/docs/notifications.md) |
| ChatGPT desktop: an alert when a reply ends while the app is in the background. "Launch at Login" is off by default. The app can show in the menu bar, the Dock, or both. Option+Space opens a chat | [ChatGPT desktop release notes](https://help.openai.com/en/articles/9703738-desktop-app-release-notes) |
| Claude desktop: Quick Entry opens from double-tap Option or Option+Space. The setup page tells the user to tick "Turn on shortcut". The app can run with no window | [Claude Quick Entry](https://support.claude.com/en/articles/12626668-use-quick-entry-with-claude-desktop-on-mac.md) |
| Docker Desktop: "Start Docker Desktop when you sign in" is off by default. The Dashboard shows "Starting the Docker Engine..." and an error dialog with the reason when the engine fails | [Docker settings](https://docs.docker.com/desktop/settings-and-maintenance/settings/), [Docker release notes](https://docs.docker.com/desktop/release-notes/) |
| Codex keys: new thread ⌘N, command menu ⌘K or ⌘⇧P, sidebar ⌘B, settings ⌘,, next and previous thread ⌘⇧] and ⌘⇧[, the key list ⌘/ | [learn.chatgpt.com/docs/reference/commands.md](https://learn.chatgpt.com/docs/reference/commands.md) |
| Slack keys: settings ⌘,, search ⌘K. GitHub Desktop keys: settings ⌘, | [Slack shortcuts](https://slack.com/help/articles/201374536-Slack-keyboard-shortcuts), [GitHub Desktop shortcuts](https://docs.github.com/en/desktop/overview/github-desktop-keyboard-shortcuts) |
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
| Bridge | The custom scheme that the main process serves. It passes a request of the window to the runner socket |
| Source list | The sources that the app reads: the runner on the same Mac, and the hub when one is paired |
| Thin sidebar | The sidebar at its normal width of 232px |
| Full list | The sidebar grown over the window, with one band for each row |
| Band | A row of the full list: a card with three parts |
| Workspace | The five screens at the foot of the sidebar: Agents, Machines, Usage, Repositories, Settings |
| Shared core | Code in `chat/client` with no DOM, which the web UI and the later phone UI both use |
| Gap | Data that a part needs and the wire does not give |

## 4. Rules

1. **The wire is frozen.** The shell uses the paths and events of the protocol and the runner spec only. A part that needs more is in the gap table, with a fallback (decision 0014, decision 5).
2. **The main process is thin.** It holds no thread state and renders nothing. It passes requests, owns the window, the menus, the notifications, the links and the updates. All screens are web UI (decision 0010).
3. **Only the app reaches the runner.** The bridge refuses each request whose origin is not the origin of the app. A frame with agent HTML gets a refusal.
4. **One client code.** The window reads the runner and the hub with the same client code and a base URL for each (protocol section 5.11).
5. **State the phone needs goes in the shared core.** The core has no DOM, no Electron and no `EventSource`. Window state stays in `web/`.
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
│   bridge: app-runner://  ──http over socket──▶ runner     │
│ preload: a small API (notify, badge, open link, version)  │
│ window: the web UI, loaded from app://                     │
│   shared core (chat/client): sources, list, rows, search  │
└────────────────────────────────────────────────────────────┘
          │ HTTPS + SSE (when a hub is paired)
          ▼
         hub
```

- **The main process** (`desktop/main/`). It runs in the Node that Electron bundles, because Electron has no Bun runtime. Bun runs the scripts and the build.
- **The preload** (`desktop/preload/`). It exposes one object through `contextBridge`, with five calls: show a notification, set the Dock badge, open a link outside, read the app version, and act on the update. It exposes no way to the runner: the bridge does that.
- **The window**. It loads the web build that ships inside the app, through a privileged `app://` scheme. So the app works with no hub and no network (decision [0007](../../decisions/0007-the-runner-owns-its-threads.md), item 7).

### 5.2 The window

- One window. Its first size is 1512 × 945 points, the size of the mocks. Its least size is 960 × 600. The shell keeps the last size and place of the window in its own file.
- The title bar is hidden (`titleBarStyle: 'hiddenInset'`). The traffic lights sit in the top row of the sidebar, as in round 12 of the mocks. That row is the drag area.
- A second window does not exist in the first build. ⌘N makes a new thread, not a window (section 5.16).
- When the owner closes the window, the app stays in the Dock with no window, and a click on the Dock icon opens it again. This is the default of a Mac app. Question 7.5 asks whether a menu bar icon comes too.
- ⌘Q quits the app. The threads go on, because the runner is its own program.

### 5.3 The line to the runner

The window cannot open a Unix socket. So the main process serves a custom scheme, `app-runner://`, and passes each request to the socket.

1. At start, the main process registers `app-runner` as privileged: `standard`, `secure`, `supportFetchAPI` and `stream`.
2. `protocol.handle('app-runner', handler)` takes each request. The handler checks `request.initiatorOrigin`. It refuses (403) each request whose origin is not `app://` of the app. A sandboxed frame has the origin `null`, so it gets 403.
3. The handler opens `http.request({ socketPath })` to the socket of the runner, with the method, the path, the headers and the body of the request. It passes the answer back as a stream, with no buffer, so an SSE frame reaches the window when the runner writes it.
4. The window reads the runner at the base URL `app-runner://runner`. The client code is the same as for the hub.
5. The runner source reads streams with the fetch reader of `chat/client/session-stream.ts`, not with `EventSource`. Rule 5 keeps the shared core free of `EventSource`.

The fallback, if the pinned Electron does not give `initiatorOrigin`: an IPC bridge through the preload, with a `MessagePort` for each stream and a check of `event.senderFrame.origin`. Issue 02 proves which one holds.

A port on `127.0.0.1` is not an option. Runner question 7.2 rejected it.

### 5.4 The line to the hub

- When a hub is paired, the window reads it over HTTPS at its URL, with the same client code.
- The pairing, the sign-in and the request headers of the hub are the sign-in spec. The shell keeps a place for the hub URL in the source list and sends nothing to it before that spec exists.
- The app joins the two lists by thread id. For a thread of its own runner, it shows the runner, not the copy (protocol section 5.8).
- With no hub, the Workspace screens that read the host API show one line: "Pair a hub to see this." (section 5.13).

### 5.5 When the runner is not there

The main process knows the state of the socket. It tells the window through the bridge: `GET app-runner://runner/v1/info` answers 503 with a reason when the socket does not answer.

| State | How the shell knows it | What the window shows |
|---|---|---|
| Starting | The socket answers no connection for the first 10s after the app starts the runner | The sidebar shows skeleton rows. A line under the top row says "Starting the runner…" |
| Not running | The socket file is missing, or no connection after 10s | A banner over the list: "The runner is not running." with the button "Start the runner". The hub threads still show, marked as copies |
| Needs approval | `getLoginItemSettings` gives `requires-approval` | The banner says "Allow the runner in System Settings to run threads on this Mac." with the button "Open Login Items" |
| Restarting | An open stream drops, and the socket answers again within 30s | Each Mac row keeps its last state with a muted mark. No banner for the first 5s. After 5s, a line "Reconnecting…". Each stream starts again from its cursor (`Last-Event-ID`) |
| Version | `GET /v1/info` gives a range that does not hold the version of the app, or a request answers "update the app" | A banner: "Update the app to read this runner." or "Update the runner." The list keeps the last data, read only |

Docker Desktop shows a page of its own while its engine starts, and an error with the reason when it fails (section 2). The shell follows that: it names the state and gives one button. Tailscale shows "Loading Backend..." in its menu with no reason. No source for Codex or Claude desktop was found.

"Start the runner" calls `launchctl kickstart` for the agent through the main process. The restart notices inside a thread (`runner_restart_*`) are the spec of the thread screens.

### 5.6 Start at login: who installs the runner

- The runner ships inside the app bundle. Its launchd plist is in `Contents/Library/LaunchAgents`.
- On the first start, the shell calls `app.setLoginItemSettings({ openAtLogin: true, type: 'agentService', serviceName })`. macOS shows its own approval. The shell asks nothing of its own before that.
- When the status is `requires-approval`, the banner of section 5.5 shows.
- The window of the app does not open at login. ChatGPT and Docker Desktop have "open at login" off by default (section 2). Ollama is the one product found that registers itself at install. Settings has the switch "Open the app at login", off.
- Each install, update and remove of the runner is a step of the app. The owner runs no command.
- An update of the app replaces the runner binary. The shell then restarts the agent, and the runner's restart rule runs (runner spec section 5.5).
- `SMAppService` needs a signed and notarized app. A dev build without a signature runs the runner by hand (`bun run runner`), and the banner says "Not running" until then.

Not verified: that `bun build --compile` makes a runner binary that runs from the bundle under the launchd agent. Issue 03 proves it, or names the other way.

### 5.7 The thin sidebar

The thin sidebar is 232px wide. From top to bottom:

1. **The top row.** The traffic lights and the title "Threads". Under it, one muted line: "4 open · 2 new · 1 needs you · 3 working". At its right, two icon buttons: "Show the full list" and "Hide the sidebar".
2. **The search row.** "Search" with the key `⌘K`, and an icon button "New thread" (a pen).
3. **The "Needs you" row.** A link with a count badge. It filters the list (section 5.10).
4. **The list.** Rows grouped by repository. Each group has a header with the repository mark, the name and a count, and it folds. Done and denied threads do not show.
5. **The foot.** One row "Workspace" with a cog icon, and the weekly quota under it (section 5.12).

A thin row has two lines:

- Line 1: the place icon (This Mac, or Host), the agent or the branch, then at its right the status: a ring with the age while it works ("4m"), "Approval 22m", "Question 4m", "Failed", or the age of the last entry.
- Line 2: the title, and a child count with a fork icon when the thread has child threads.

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

1. **The task and its latest event.** An icon, a bold label with an age, and the latest event, at most 2 lines. The labels: "Working 4m", "Fixing 2m", "Waiting 14m", "Stopped 1d", "Ready 1d", "Denied", "Merged 3h".
2. **The work produced.** One line for each kind: "3 files not committed +42 −8", "2 commits to push on fix/login", and one line for each pull request ("#214 Agent fixing e2e"). With more than 3 pull requests, one summary line ("5 PRs · 2 merged · 1 failing · 1 checking · 1 ready"), then one chip for each pull request: an icon and the number, with a ring while the agent fixes it. With nothing: "No changes yet".
3. **The next action and its owner.** A label that names who acts, a line of text, and at most two buttons.

| Owner | Label | Example text | Buttons |
|---|---|---|---|
| You | Needs you | "Approve the push to main" | Approve, Deny |
| You | Needs you | The question of the agent | One button for each option |
| You | Needs you | "The agent gave up on #33 after 3 tries" | "Ask to fix #33" |
| Agent | Agent fixing | "e2e on #214 · try 2 of 3" | None |
| Agent | Agent working | "Nothing for you yet" | None |
| You | Ready for you | "Merge #214" | Merge |
| CI | Waiting for CI | "Merge when green" | None |
| None | Done, Stopped | None | None |

A pure function in the shared core gives the owner, the label, the text and the buttons from the summary and the state (section 5.22). Section 5.24 says which inputs the wire does not give yet.

### 5.10 Needs you

- The row "Needs you" shows the number of threads with the "needs you" mark. The number is the same in the summary line of the top row and in the Dock badge.
- A click filters the list (thin and full) to those threads, as a view with the empty text "Nothing needs you." A second click, or Esc, clears the filter.
- A thread in the filter shows its part 3 with its buttons in place: an approval answers with `approval.answer`. The other buttons that need a gap (Merge, Ask to fix) are hidden until their data exists.

The needs-you sidebar spec decided which threads need the owner, and why (section 5.15 says what this spec keeps of it).

### 5.11 Search and the palette

- ⌘K opens the palette, as in Codex, Slack and Linear (section 2).
- The palette has three groups: "Go to" (Full list, Needs you, New thread, Agents, Machines, Usage, Repositories, Settings), then threads, then agents. It shows at most 12 items. ↑ and ↓ move, Enter opens, Esc closes.
- The search is over the summaries that the app holds: the title, the repository, the branch and the agent. It runs in the shared core, with no request.
- A search of the text inside the logs is a gap (section 5.24).

### 5.12 The Workspace foot and the quota

- The foot row "Workspace" opens the last Workspace screen that the owner used, or Agents the first time.
- Under it, a bar and the text "41% of week". Its title (hover text): "Weekly quota: 41% used. It resets Thu 09:00."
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
| Repositories | A table: repository, "New threads run on" (This Mac or Host), image (Ready, Building), open count, and the default mode. "Add a repository" | The open count: the summaries. The image: the host API. "New threads run on": a setting of the app. The default mode: a runner setting (gap, question 7.1) |
| Settings | Section 5.14 below | |

The "Open" action of a repository row goes back to the full list and scrolls to that group with a short flash.

### 5.14 The settings screens

| Group | Setting | Values | Where it lives |
|---|---|---|---|
| General | Theme | Light, Dark, System (the default) | Local: the key `theme` of today |
| General | Where a new thread runs | This Mac (the default with no hub), Host | The shared core settings, stored by the app |
| General | Open the app at login | Off (the default) | The main process (`setLoginItemSettings` of the app, not of the runner) |
| This Mac | Keep the Mac awake while a turn runs | Off, On power only (the default), Also on battery | The runner (question 7.1) |
| This Mac | Resume a cut turn after a restart | On (the default) | The runner (question 7.1) |
| Repository | Resume a cut turn: an override | Use the default, On, Off | The runner (question 7.1) |
| Repository | Default mode for new threads | The modes of the driver | The runner (question 7.1) |
| Notifications | Alert on this Mac when a thread needs you | On (the default) | Local, read by the main process |
| Notifications | Alert on this Mac when a turn ends | Only when the app is in the background (the default), Always, Never | Local, read by the main process |
| Notifications | Push to the phone, push when a thread ends, mail a daily digest | As today | The host API of today |
| Approvals | Ask before a push or a pull request | As today | The host API. It holds for host runs only. A Mac thread runs in the mode of its provider (runner rule 5) |
| Shortcut | Global shortcut | Off (the default), a key the owner picks | The main process (question 7.3) |

The "This Mac" group shows only when the runner answers. The per-repository rows sit on the repository page of the Repositories screen.

Decision [0013](../../decisions/0013-product-scope.md) cuts themes and a large settings screen from the first build. This list keeps to the switches that the runner spec and the shell need, plus the light and dark switch.

### 5.15 What this spec replaces and keeps

| Earlier spec | Part | This spec |
|---|---|---|
| App shape (2026-12-15) | Two sidebar views, Threads and Dashboard, with a swap row at the foot | Replaced by the "Workspace" foot row and the section sidebar (section 5.12) |
| App shape | The chord G then D to swap the views | Replaced: ⌘K and the palette "Go to" group, and ⌘, for Settings |
| App shape | The app opens on a new thread | Kept. Codex, ChatGPT and Claude desktop open on a new chat |
| App shape | The search row with its key, skeleton rows, ages with no space | Kept |
| App shape | The six dashboard screens (Home, Runs, Known issues, Schedule, Machine, Usage) | Replaced by the five Workspace screens. Runs, Known issues and Schedule stay reachable from the palette and an agent page. Their links keep working |
| Needs you sidebar (2026-12-16) | Sections Needs you, Working, Snoozed, Settled | Replaced by groups by repository, the "Needs you" filter and part 3 of a row. Done and denied threads leave the list |
| Needs you sidebar | The needs Answer, Offer, Failed and New host | Kept as inputs of part 3. Answer, Failed and Offer become the "Needs you" rows of section 5.9 |
| Needs you sidebar | The hover card | Replaced by the band of the full list, which shows the same words |
| Needs you sidebar | The ⋯ menu and the right-click menu: rename, copy a link, snooze, dismiss | Kept on both the thin row and the band (section 5.17). Snooze and dismiss write to the host API for a host thread. For a Mac thread they wait on the wire (gap) |
| Needs you sidebar | Generated titles and repository marks | Kept. The title comes from the summary. The mark is drawn from the repository of the place |

### 5.16 The keyboard map

| Key | Action | Where | Products with the same key |
|---|---|---|---|
| ⌘K | Open the palette | Anywhere | Codex, Slack, Linear |
| ⌘N | New thread | Anywhere | Codex, Slack (new message) |
| ⌘, | Open Settings | Anywhere | Codex, Slack, GitHub Desktop |
| ⌘B | Hide or show the sidebar | Anywhere | Codex |
| ⌘⇧L | Show or hide the full list | Anywhere | No product found. A pick of this draft |
| ⌘⇧] and ⌘⇧[ | Next and previous thread in the list | Anywhere | Codex |
| ⌘⇧N | Show the "Needs you" filter | Anywhere | No product found. A pick of this draft |
| ⌘/ | Show the list of keys | Anywhere | Codex |
| ↑ ↓, j k | Move the keyboard mark | Full list, palette | Linear (j k) |
| Enter | Open the marked row | Full list, palette | All |
| Esc | Close the top layer: dialog, menu, palette, full list, Workspace screen, in that order | Anywhere | All |

- One-key keys (j, k) work only outside a text field and with no layer open (`isShortcut` of today).
- The composer keys (Enter to send) are the spec of the thread screens.
- One table in `web/` holds the map. The menus, the key list (⌘/) and the palette read it.

### 5.17 Menus

- **The app menu.** About, Check for updates, Settings… (⌘,), Hide, Quit (⌘Q).
- **File.** New thread (⌘N), Close window (⌘W).
- **Edit.** The standard roles: undo, redo, cut, copy, paste, select all.
- **View.** Hide the sidebar (⌘B), Full list (⌘⇧L), Needs you (⌘⇧N), Reload (only in a dev build), Toggle developer tools (only in a dev build), Actual size, Zoom in, Zoom out.
- **Go.** Next thread, Previous thread, the five Workspace screens.
- **Window** and **Help**, with the standard roles. Help opens the key list.
- **A row menu** (⋯ and right-click on a row or a band): Open, Rename, Copy link, Archive (`thread.update` with `archived`), Delete (`thread.delete`, after a confirm dialog). Snooze and Dismiss as section 5.15 says.
- **The Dock menu.** New thread, and the threads that need the owner, at most 5.

The menus are web menus (Base UI `Menu`) inside the window, except the app menu bar and the Dock menu, which the main process builds.

### 5.18 Desktop notifications

- An alert shows when a thread gets the "needs you" mark: an approval, a question from the agent, or a failure. It does not show when the window has focus and that thread is open.
- An alert shows when a turn ends only when the app is not in front. Codex has the same choice (never, in the background, always) and ChatGPT alerts in the background. The default is a pick of this draft. Question 7.2 asks.
- The alert text: the title of the thread, then one line ("Wants to push to main", "Asks a question", "Failed", "Done").
- A click on an alert opens the window on that thread.
- The Dock badge is the "needs you" count. No badge at 0.
- The window decides when to alert, from the summary stream of the shared core. It asks the main process to show it through the preload. The main process shows it with the Electron `Notification`.
- With the app quit, no Mac alert shows. Push to the phone is the hub's (the spec of the hub copy).

### 5.19 Links into a thread

- The shell registers one scheme. Its name is the name of the app, which waits on the task of the final name (decision 0014, item 7). Until then, the code holds the name in one constant.
- Forms, as in Claude and Codex: `<scheme>://threads/<thread id>` opens a thread. `<scheme>://threads/new` opens a new thread. `<scheme>://settings` opens Settings. Nothing else.
- The main process reads the link, checks that the id has the shape of a thread id, and tells the window to go there. A link never runs a command and never fills the composer. The GitHub Desktop bug of 2017 came from a link that did more than open a place (section 2).
- A link to a thread that the app does not know opens the list with the line "No such thread on this Mac or the hub."
- The web UI keeps its route `/threads/$threadId`, so the same path works in a browser.

### 5.20 Light and dark

The shell uses the Graphite tokens of the look and feel of round 4 of the mocks. The tokens are CSS variables on `:root`, redefined for `prefers-color-scheme: dark` and for `[data-scheme="dark"]`.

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

- The main process sets `nativeTheme.themeSource` from the theme setting, so the menus and the title area match the window.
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
| The row view model: the label with its age, the owner and the buttons of part 3 | The phone shows the same three parts in a narrow form |
| The search over the summaries | The phone has the same search |
| The settings of the app that are not about one device: where a new thread runs | The same choice on the phone |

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
| Thin row line 1: place, agent, status | The runner and the place, the provider and model, the state name, the "needs you" mark, the time of the last entry (wire) |
| Thin row line 2: title, child count | The title, and the count of summaries whose parent is this thread (wire) |
| "Done and denied threads do not show" | The state name and the archived mark (wire) |
| Top line: open, new, needs you, working | Open: not archived. Needs you: the mark. Working: the state name. New: the last `seq` against the seen mark (gap: the summary has no seen mark) |
| Part 1: label | The state name (wire). Its age: the time the state began (gap). Fallback: the time of the last entry |
| Part 1: latest event | Gap. Fallback: the title on 2 lines |
| Part 2: work produced | Gap. Fallback: "No changes yet" is not shown. The part is empty |
| Part 3: owner and label | The state name and the mark (wire), through the row view model |
| Part 3: approval and question buttons | The state of the thread: `GET /v1/threads/:thread/events?tail=1`, opened only for rows with the "needs you" mark. The answer: `POST /v1/threads/:thread/commands` with `approval.answer` (wire) |
| Part 3: "Agent fixing", "Ready for you", "Waiting for CI", Merge, "Ask to fix" | Gap |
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
| Settings: keep-awake, resume a cut turn, default mode | Gap (question 7.1) |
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
| Pull requests of a thread, their checks, and who fixes them | Part 2, part 3 | Hidden | A summary field, or an event of the spec of the drivers or the hub copy |
| Files not committed and commits to push | Part 2 | Hidden | The runner reads git in the place. Protocol spec |
| The quota of the Mac account | Quota bar, Usage | The host week only | The drivers spec (`rate_limit.sample` from the Claude driver) |
| The list of runners on the hub, and the numbers of a Mac | Machines | This Mac and Host only | The spec of the hub copy |
| A search of log text | Search | Titles, repositories, branches, agents only | A path of a source, through the protocol spec |
| Snooze and dismiss for a Mac thread | Row menu | Hidden for a Mac thread | The protocol spec |
| Runner settings: keep-awake, resume a cut turn, default mode | Settings | The screens show, and their switches are off and read "Needs a newer runner" | Question 7.1 |
| The name of the link scheme | Links | A placeholder constant | The task of the final name (decision 0014, item 7) |

## 6. Decisions

The owner decided these, in the state of this build:

1. The runner is its own program, started at login as a launchd agent.
2. The app reaches the runner over a Unix socket of mode `0600`. The main process passes the requests of the window.

Items 3 to 12 are each a reversible pick of this draft under the product rule. The owner may change each one.

3. **The bridge is a custom scheme with an origin check, not IPC.** It keeps one client code and a base URL for each source (protocol section 5.11), and the fetch stream works as it is. The IPC bridge is the fallback (section 5.3). No product data. This is a security choice, and the origin check is what makes it hold.
4. **The web UI loads from inside the app, not from the hub.** The app must work with no hub (decision 0007, item 7).
5. **The app registers the runner at first start, through `SMAppService`.** The three products found (Docker Desktop, Tailscale, Ollama) each install their service from the app and show an approval of macOS.
6. **The window does not open at login.** ChatGPT and Docker Desktop have it off by default. Ollama is the exception.
7. **Closing the window keeps the app in the Dock.** The Mac default, and Claude desktop runs with no window. ChatGPT offers the Dock or the menu bar. Question 7.5 asks about a menu bar icon.
8. **⌘K, ⌘N, ⌘, and ⌘B** as Codex, Slack and GitHub Desktop have them. ⌘⇧L and ⌘⇧N have no product behind them.
9. **The link forms of Claude and Codex**: one path to open a thread, one for a new thread, one for Settings. A link only opens a place.
10. **An update downloads by itself and applies at restart.** Claude desktop, Ollama and Slack do this.
11. **Notifications on "needs you" by default, and on a turn end only in the background.** Question 7.2 asks.
12. **The app opens on a new thread.** Kept from the app shape spec. Codex, ChatGPT and Claude desktop do this.

## 7. Open questions

Each one has a recommendation. The spec is written with it in place. The same questions, in the shape of the review page, are in the questions file of this build.

1. **Where do the runner settings live?** The keep-awake, "resume a cut turn" and the default mode of each repository have no path on the wire. A) A settings path on the runner, added through the protocol spec. B) A file in the data folder of the runner, which the main process writes and the runner watches. C) Both: the file now, the path later. Recommendation: A. T3 Code keeps these settings on its server and serves them to its client (runner spec section 2). The phone can then read them through the hub. B works only on the Mac and only from the shell. No data on the cost of either.
2. **Which events alert on the Mac by default?** A) "Needs you" only. B) "Needs you", plus a turn end while the app is in the background. C) Each turn end and each "needs you". Recommendation: B. Codex offers the background choice for a turn end and keeps approvals on their own switch. ChatGPT alerts when a reply ends in the background. No source gives the default of any product.
3. **Does the app have a global shortcut by default?** Decision 0010 names one. A) Off, with a key picker in Settings. B) On, Option+Space, shows the window on a new thread. C) On, a key no other app takes. Recommendation: A. Claude and ChatGPT both use Option+Space, so a default would clash on the Mac of a person with either. The setup page of Claude asks the user to turn the shortcut on.
4. **Do the Workspace screens keep a section sidebar, or take the full width?** Round 12 of the mocks has a demo switch for both. A) A section sidebar of the five screens. B) Full width with a back button. Recommendation: A. It is the default of the mocks, and the open count stays in view. No product source was read for either form.
5. **Does the app add a menu bar icon?** A) No, the Dock only. B) A menu bar icon with the "needs you" count and the threads that need the owner. C) A setting with the Dock, the menu bar, or both, as ChatGPT. Recommendation: A for the first build. The Dock badge and the Dock menu give the count and the threads. No source covers the close behavior of most products. B or C can come later with no change to the rest.

## 8. Waves

No time is given: no measured base exists for one.

| Issue | What it builds | Open question that can change it |
|---|---|---|
| [01](issues/01-electron-shell.md) | The shell: main process, window, `app://` load of the web build, preload, Chrome tools attach | None |
| [02](issues/02-runner-bridge.md) | The bridge: `app-runner://` to the socket, the origin check, the stream with no buffer | None |
| [03](issues/03-runner-states-and-login.md) | The runner states, the banner, and the launchd agent through `SMAppService` | None |
| [04](issues/04-shared-thread-list.md) | The shared core: the source list, the joined list, the "needs you" count, the row view model, the search | None |
| [05](issues/05-thin-sidebar.md) | The thin sidebar: the top row, search row, "Needs you" row, groups by repository, thin rows, the foot | None |
| [06](issues/06-full-list.md) | The full list: the grow in 280ms, the bands, the three parts, the keyboard mark | None |
| [07](issues/07-needs-you-filter.md) | The "Needs you" filter and the answer of an approval in place | None |
| [08](issues/08-palette.md) | The palette and the search | None |
| [09](issues/09-workspace.md) | The Workspace foot, the quota bar, the section sidebar and the five screens | Question 7.4 |
| [10](issues/10-settings.md) | The settings screens, with the runner group behind a port and a fake | Question 7.1, 7.3 |
| [11](issues/11-keys-and-menus.md) | The keyboard map, the app menu, the row menu, the Dock menu | None |
| [12](issues/12-notifications.md) | The alerts and the Dock badge | Question 7.2 |
| [13](issues/13-thread-links.md) | Links into a thread, with the scheme in one constant | None. The name waits on the name task |
| [14](issues/14-local-package-and-update-row.md) | The dev command, the unsigned package, the "Restart to update" row | None |

These parts wait:

| Part | It waits for |
|---|---|
| The runner group of Settings, wired to the runner | Question 7.1, then the protocol spec or the runner build |
| Part 2 of a band, and the gap parts of part 3 | The gap table (section 5.24) |
| The sign-in and the requests to the hub | The sign-in spec |
| The signature, the notarization, the feed of updates and the release job | The Apple Developer account of the owner, and a spec of the release |
| The name of the link scheme and the id of the app | The task of the final name |

| Wave | Issues |
|---|---|
| 1 | 01 (the shell), 04 (the shared core). They do not depend on each other |
| 2 | 02 (the bridge, on 01), 05 (the thin sidebar, on 04), 08 (the palette, on 04) |
| 3 | 03 (on 02), 06 (on 05), 07 (on 05 and 02), 09 (on 05), 11 (on 05 and 06) |
| 4 | 10 (on 09), 12 (on 02 and 04), 13 (on 01), 14 (on 01) |

## 9. Done when

1. The shell opens on a Mac with the runner of the runner build and shows its threads, with no hub.
2. A test sends a request from a sandboxed frame in the window to `app-runner://` and gets 403.
3. A test stops the runner and starts it again. The window shows "Reconnecting…" after 5s and then the threads, and each stream goes on from its cursor.
4. The full list grows in 280ms. A recording at 60 frames per second shows each row in its place in each frame.
5. The row view model gives the owner, label, text and buttons of section 5.9 for each case that the wire gives.
6. An approval answered from the "Needs you" filter reaches the runner as one `approval.answer`.
7. Each row of section 5.23 is built, or shows its fallback.
8. `bun preflight` passes.

## 10. Out of scope

- Everything inside a thread: the turns, the composer, the cards, the right panel, the new thread flow, the trust step, the restart notices: the spec of the thread screens.
- The phone, and its narrow form of the list: the phone spec. This spec only puts the shared state in the core.
- The sign-in, the pairing of a Mac and the requests to the hub: the sign-in spec.
- The signature, the notarization, the feed of updates and the release job of the app.
- The final name, the app id and the link scheme name: the task of the final name.
- A second window, a tray-only mode, and Windows or Linux builds.
- A change to the wire: the protocol spec.
