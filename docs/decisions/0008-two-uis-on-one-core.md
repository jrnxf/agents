# 0008: Two UIs on one core

Status: the owner picked the option on 2026-12-19, in a review of three options. The owner approved the record for the repository on 2026-12-20.

## Question

The system has three apps: a desktop app, a browser app and a phone app. How much of the front end do they share?

## The data

| Fact | Where |
|---|---|
| The web UI is 52,539 lines of React for the browser, on Base UI | `web/src`, TypeScript without tests, counted on 2026-12-19 |
| The chat client is 4,725 lines. It imports only `react` and `diff`, and it reads no `window` and no `document` | `chat/client` |
| The chat protocol is 1,094 lines of types | `chat/protocol` |
| The chat parts take the state of the chat client as props | Decision 0005 |
| The web app and the phone app of T3 Code share 202,018 lines of core code and 0 UI files | Its public repository at `v0.1.17` |
| The docs of Base UI name browsers only | base-ui.com, read on 2026-12-19 |
| The docs of Expo name Android and iOS as its native targets, and the web through React Native for Web | docs.expo.dev, read on 2026-12-19 |

## Decision

**Two UIs on one core.**

- One React web UI on Base UI. It serves the browser and the desktop app.
- A separate phone UI in React Native, when the phone app becomes a native app (decision 0009).
- Everything under the screen is the same code on each device: the protocol, and the state of a thread while it streams.
- The browser app is not a third UI. It is the build that the desktop shell shows, and the service serves it today. It stays as a by-product, and no work is planned for it alone.

A rendered page or a diagram is HTML on each device. The phone app shows it in a web view.

## The options

| Option | Phone UI | Desktop UI | Web UI lines that go away | Why it lost, or won |
|---|---|---|---|---|
| Two UIs on one core | Native, when the native app exists | React on Base UI | 0 | Picked. Each device gets its best UI. The hard part of a chat app, the state of a stream, exists one time |
| One UI in Expo for all three | Native | React Native for Web, in a shell | 52,539 | The desktop loses Base UI and the web UI that exists. A file for each platform brings Base UI back, and then each screen exists two times anyway |
| The web UI on each device, for good | A web page | React on Base UI | 0 | The phone app stays a web page: its lists, its gestures and its keyboard behave as a web page does |

## Consequences

- Each screen exists two times once the phone app is native.
- `chat/client` must stay free of the DOM. One of its two stream readers uses `EventSource` of the browser. Nobody has checked that React Native has it.
- With an Electron desktop (decision 0010) and a native phone app, the web UI runs in Chromium only. That is the one engine that the browser tests cover.

## What can reverse it

A phone UI that proves too much work to keep next to the web UI. The web UI on the phone is then the fallback, and it exists.
