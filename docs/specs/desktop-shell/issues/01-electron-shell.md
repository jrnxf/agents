# The Electron shell

Wave 1. Spec: [the desktop shell](../spec.md), sections 5.1, 5.2, 5.3 and 5.20. Decision: [0010](../../../decisions/0010-a-thin-electron-shell.md).

## What

1. A folder `desktop/` with its own `package.json`, behind the lint wall of decision 0012. It pins Electron 45 or later, because the origin check of issue 02 needs `request.initiatorOrigin`, which came in Electron 45 (spec section 2).
2. The main process (`desktop/main/`). It registers `app` as a privileged scheme (`standard`, `secure`, `supportFetchAPI`, `stream`, no `corsEnabled`) and serves the web build at `app://app` with `protocol.handle`. The handler decodes the path, then checks that it stays inside the build folder. The path `/runner/` is kept for issue 02 and answers 404 until then.
3. One window of 1512 × 945 points, least size 960 × 600, with `titleBarStyle: 'hidden'`, `contextIsolation`, `sandbox` and no `nodeIntegration`. `trafficLightPosition` puts the traffic lights on the center line of the top row of the sidebar. The Electron docs pair `trafficLightPosition` with `'hidden'`. The shell keeps the size and place of the window in a file of its own.
4. The navigation lock. `will-navigate` to an origin other than `app://app` is denied. `setWindowOpenHandler` denies each new window. Both paths hand the link to the same scheme check as `openExternal` of item 7: only an `https:` or a `mailto:` link opens in the browser. Each other scheme is refused and logged (spec section 5.3).
5. The permission handlers. The main process sets `setPermissionRequestHandler` and `setPermissionCheckHandler` on the default session. Both allow `clipboard-sanitized-write` from the main frame of `app://app` only (origin and `details.isMainFrame`), and deny each other permission (spec section 5.3). The alerts of issue 12 need none: they use the Electron `Notification` of the main process.
6. The theme copy. The main process keeps the theme value in a file of its own. At start, it reads the copy, sets `nativeTheme.themeSource` to it, and sets the background color of the window to `--page` of the scheme. So no white flash shows.
7. The preload (`desktop/preload/`). One object through `contextBridge` with the calls of spec section 5.1 that this issue adds: `version()`, `openExternal(url)`, `setTheme(theme)` and `chooseFolder()`. `openExternal` refuses each scheme other than `https:` and `mailto:`. The web UI calls `setTheme` on each change of the theme. Each IPC handler checks `event.senderFrame.origin` first. Each later issue adds its own calls, as the table of section 5.1 says.
8. Closing the window hides it, and the web UI keeps running. A click on the Dock icon shows it again. ⌘Q quits.
9. The top row of the sidebar is the drag area. The traffic lights sit in it.
10. A dev command `bun run desktop` builds `web/` and starts Electron on it, with `--remote-debugging-port` in the dev build only.

## Why

Each later issue needs a window that loads the web UI with no hub. Decision 0010 names "an agent can drive it with the Chrome tools" as not verified. This issue verifies it. The navigation lock keeps the app origin for the web build alone (spec section 5.3). The main process cannot read the `localStorage` of the window before the window exists, so it needs its own copy of the theme (spec section 5.20).

## Acceptance check

- `bun run desktop` opens the window. `chrome-devtools-axi` attaches to the port and lists one page at `app://app/`. Record in the pull request whether it attached, as decision 0010 asks.
- A screenshot through `chrome-devtools-axi` shows the window at 1512 × 945 with the traffic lights on the center line of the top row of the sidebar, in light and in dark. A second screenshot with another `trafficLightPosition` shows the lights in another place, so the value takes effect.
- With the theme set to Dark, a restart of the app shows a dark window from its first frame. A recording through `chrome-devtools-axi` shows no white frame.
- A call to `require` in the window fails: no Node in the renderer.
- `location.href = 'https://example.com'` in the window leaves the window on `app://app`, and the main process logs a link sent to the browser.
- `window.open('https://example.com')` makes no new window.
- `fetch('app://app/..%2fpackage.json')` and `fetch('app://app/%2e%2e/%2e%2e/package.json')` from the window get 404. A unit test of the path check gives a path that decodes outside the build folder and gets a refusal.
- `openExternal('file:///etc/hosts')` opens nothing.
- `chooseFolder()` opens the folder dialog on the window, and a cancel gives nothing.
- A click on a link to `file:///etc/hosts` in the window opens nothing, and the main process logs a refused scheme. A click on a link to `x-custom://a` does the same.
- `navigator.mediaDevices.getUserMedia({ audio: true })` in the window is refused.
- `navigator.clipboard.writeText('x')` in the window works, and the clipboard then holds `x`.
- The same call in a sandboxed `srcdoc` frame in the window is refused.
- After the window closes, a timer in the web UI still runs, and a click on the Dock icon shows the window with its state kept.
- `bun preflight` passes.

## Tests

1. "the renderer can reach Node"
2. "the window navigates away from the app origin"
3. "a link with a `file:` scheme opens in another app"
4. "an encoded path reads a file outside the build folder"
5. "a white flash shows before the web UI paints in dark mode"
6. "closing the window quits the app"

## Dependencies

None.
