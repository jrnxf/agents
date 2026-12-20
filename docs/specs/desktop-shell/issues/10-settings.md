# The settings screens

Wave 4. Spec: [the desktop shell](../spec.md), section 5.14. Open questions: 7.1 and 7.3.

## What

1. The Settings screen of the Workspace, with the groups of section 5.14: General, This Mac, Notifications, Approvals, Shortcut.
2. General: the theme (Light, Dark, System), "Where a new thread runs" (a setting of the shared core), "Open the app at login" (off, through the preload to `setLoginItemSettings` of the app).
3. This Mac: the keep-awake (Off, On power only, Also on battery) and "Resume a cut turn after a restart". The repository page of the Repositories screen: the override of "resume a cut turn" and the default mode, from the modes of the driver.
4. The runner group reads and writes through one port in the shared core, `RunnerSettings`, with a fake. With the real runner, the switches are off and read "Needs a newer runner", until question 7.1 is answered and the runner gives a way.
5. Notifications: the two Mac switches of section 5.14, kept locally and read by the main process. The phone and mail switches reuse the setting of today.
6. Approvals: "Ask before a push or a pull request", as today, with the line "For runs on the host."
7. Shortcut: off, with a key picker. The main process registers the key with `globalShortcut` when one is set. The key shows the window on a new thread.

## Why

The runner spec moves the screens of the keep-awake, "resume a cut turn" and the default mode to the screens (its section 8). Decision 0013 keeps the screen small: only the switches that the runner and the shell need, plus the theme.

## Acceptance check

- With the fake `RunnerSettings`, a change of the keep-awake to "Also on battery" writes one change, and the screen shows it after a reload.
- With the real runner, the This Mac group shows "Needs a newer runner" and sends nothing.
- A change of the theme to Dark changes the window and the menus at once.
- A shortcut set to a key opens the window on a new thread from another app. Clearing it frees the key.
- A screenshot of Settings at 1512 × 945 in light and in dark.
- `bun preflight` passes.

## Tests

1. "a runner setting changes on screen but not on the runner"
2. "the global shortcut stays taken after it is cleared"

## Dependencies

Issue 09.
