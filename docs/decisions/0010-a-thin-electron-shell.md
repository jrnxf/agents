# 0010: The desktop app is a thin Electron shell

Status: the owner picked the option on 2026-12-19, in a review of four options. The owner approved the record for the repository on 2026-12-20.

## Question

With a hub and a runner, the desktop app holds no server. It is a window for the web UI, plus what only a native app can do. Which shell does it use?

## What the desktop app must do

- Show a chat with rich output, and show HTML that an agent made, inside a closed frame.
- Start the runner on the Mac and watch it.
- Give a global shortcut, notifications, links that open a thread, and updates of itself.
- Let an agent open, drive and inspect it, because that is how the owner checks a UI.

## The data

| Fact | Where |
|---|---|
| T3 Code, Orca, Paseo and Emdash all name `electron` in their package files. None names Tauri or Electrobun | A code search of their public repositories on 2026-12-19 |
| "macOS has no WKWebView driver tool". The test path of Tauri there is a WebdriverIO service with a server built into the app | tauri.app, WebDriver, read on 2026-12-19 |
| The browser tests of agents run in Chromium only | `playwright.config.ts` |
| App size: Electron 244 MB to 323 MB, Tauri 9 MB to 57 MB. Idle memory: Electron 128 MB to 409 MB, Tauri 109 MB to 172 MB | Two independent comparisons, read through a search summary and not from the pages |
| Start time in the one test that has it: Electron 273 ms, Tauri 311 ms | The same |
| Electrobun claims an app of about 14 MB. In the one independent test, its app had to bundle Chromium: 418 MB on disk and 208 MB idle | Its docs, and the same comparison |

## Decision

**A thin Electron shell.** It loads the web UI and adds the Dock icon, the links that open a thread, a global shortcut, notifications and the start of the runner. It bundles no server.

The reason is not the tests that exist. An agent can open, drive and inspect the real app with the Chrome tools that it uses each day, because Electron is Chromium. An agent writes a page and checks it in Chrome, and the desktop app then shows that page in the same engine.

## The options

| Option | Engine on macOS | Shell language | Why it lost, or won |
|---|---|---|---|
| A thin Electron shell | Its own Chromium | JavaScript | Picked. One engine for the desktop, the tests and the tools of the agents. Four teams with the same product made this choice |
| A Tauri shell | The WebKit of the system | Rust, with JavaScript plugins | The desktop stays on WebKit for good, and each visual check runs in two engines. A second tool chain drives the app, only for the desktop. It is the better pick when a small download is a goal of the product |
| No shell: a browser tab, plus the runner as a daemon | The browser's | None | No global shortcut. The owner would not use the browser app as the end state. It is the first step of the pick at no cost, because the shell only wraps this |
| An Electrobun shell | The WebKit of the system, or its own Chromium | TypeScript on Bun | Its one independent test is worse than Electron, and no rival that was checked uses it |

## Consequences

- The price is size and memory, not the feel. Most of the memory of a large Electron app is its page and its server, not the shell. This shell has no server inside.
- Each shell on the list shows the same web build. A change of shell later costs only the shell.

## What is not verified

- Whether the browser tool of the owner's agents attaches to an Electron window.
- How the web UI runs in WebKit on a Mac. Nobody measured it.
- The size of this app. It has no measured number.

## What can reverse it

A measured need for a small download, or a browser tool that cannot attach to the Electron window.
