# The Electron shell

Wave 1. Spec: [the desktop shell](../spec.md), sections 5.1, 5.2 and 5.20. Decision: [0010](../../../decisions/0010-a-thin-electron-shell.md).

## What

1. A folder `desktop/` with its own `package.json`, behind the lint wall of decision 0012. It pins one Electron version.
2. The main process (`desktop/main/`). It registers `app://` as a privileged scheme and serves the web build from inside the app with `protocol.handle`. It opens one window of 1512 × 945 points, least size 960 × 600, with `titleBarStyle: 'hiddenInset'`, `contextIsolation`, `sandbox` and no `nodeIntegration`. It keeps the size and place of the window in a file of its own.
3. The background color of the window is `--page` of the scheme, and `nativeTheme.themeSource` follows the theme key, so no white flash shows.
4. The preload (`desktop/preload/`). One object through `contextBridge` with five calls: notify, set the badge, open a link outside, read the version, act on the update. Each IPC handler checks `event.senderFrame.origin` first. The calls do nothing yet past a log line, except the version.
5. Closing the window keeps the app in the Dock. A click on the Dock icon opens the window again. ⌘Q quits.
6. The top row of the sidebar is the drag area. The traffic lights sit in it.
7. A dev command `bun run desktop` builds `web/` and starts Electron on it, with `--remote-debugging-port` in the dev build only.

## Why

Each later issue needs a window that loads the web UI with no hub. Decision 0010 names "an agent can drive it with the Chrome tools" as not verified. This issue verifies it.

## Acceptance check

- `bun run desktop` opens the window. `chrome-devtools-axi` attaches to the port and lists one page with an `app://` URL. Record in the pull request whether it attached, as decision 0010 asks.
- A screenshot through `chrome-devtools-axi` shows the window at 1512 × 945 with the traffic lights in the top row of the sidebar, in light and in dark.
- A call to `require` in the window fails: no Node in the renderer.
- `bun preflight` passes.

## Tests

1. "the renderer can reach Node"
2. "a white flash shows before the web UI paints in dark mode"
3. "closing the window quits the app"

## Dependencies

None.
