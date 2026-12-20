# The Electron shell

Wave 1. Spec: [the desktop shell](../spec.md), sections 5.1, 5.2, 5.3 and 5.20. Decision: [0010](../../../decisions/0010-a-thin-electron-shell.md).

## What

1. A folder `desktop/` with its own `package.json`, behind the lint wall of decision 0012. It pins one Electron version.
2. The main process (`desktop/main/`). It registers `app` as a privileged scheme (`standard`, `secure`, `supportFetchAPI`, `stream`, no `corsEnabled`) and serves the web build at `app://app` with `protocol.handle`. A path must stay inside the build folder. The path `/runner/` is kept for issue 02 and answers 404 until then.
3. One window of 1512 × 945 points, least size 960 × 600, with `titleBarStyle: 'hiddenInset'`, `contextIsolation`, `sandbox` and no `nodeIntegration`. It keeps the size and place of the window in a file of its own.
4. The navigation lock. `will-navigate` to an origin other than `app://app` is denied, and its link opens in the browser. `setWindowOpenHandler` denies each new window, and its link opens in the browser.
5. The background color of the window is `--page` of the scheme, and `nativeTheme.themeSource` follows the theme key, so no white flash shows.
6. The preload (`desktop/preload/`). One object through `contextBridge` with five calls: notify, set the badge, open a link outside, read the version, act on the update. Each IPC handler checks `event.senderFrame.origin` first. The calls do nothing yet past a log line, except the version.
7. Closing the window keeps the app in the Dock. A click on the Dock icon opens the window again. ⌘Q quits.
8. The top row of the sidebar is the drag area. The traffic lights sit in it.
9. A dev command `bun run desktop` builds `web/` and starts Electron on it, with `--remote-debugging-port` in the dev build only.

## Why

Each later issue needs a window that loads the web UI with no hub. Decision 0010 names "an agent can drive it with the Chrome tools" as not verified. This issue verifies it. The navigation lock keeps the app origin for the web build alone (spec section 5.3).

## Acceptance check

- `bun run desktop` opens the window. `chrome-devtools-axi` attaches to the port and lists one page at `app://app/`. Record in the pull request whether it attached, as decision 0010 asks.
- A screenshot through `chrome-devtools-axi` shows the window at 1512 × 945 with the traffic lights in the top row of the sidebar, in light and in dark.
- A call to `require` in the window fails: no Node in the renderer.
- `location.href = 'https://example.com'` in the window leaves the window on `app://app`, and the main process logs a link sent to the browser.
- `window.open('https://example.com')` makes no new window.
- `app://app/../package.json` gets 404.
- `bun preflight` passes.

## Tests

1. "the renderer can reach Node"
2. "the window navigates away from the app origin"
3. "a white flash shows before the web UI paints in dark mode"
4. "closing the window quits the app"

## Dependencies

None.
