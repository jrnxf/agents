# The settings screens

Wave 5. Spec: [the desktop shell](../spec.md), section 5.14. Open questions: 7.1 and 7.3.

## What

The shell owns these screens. The thread screens own the mode pick inside a thread.

1. The Settings screen of the Workspace, with the groups of section 5.14: General, This Mac, Notifications, Approvals, Shortcut.
2. General: the theme (Light, Dark, System), "Where a new thread runs" (a setting of the shared core), "Open the app at login" (off, through the preload to `setLoginItemSettings` of the app).
3. This Mac: the keep-awake (Off, On power only, Also on battery) and "Resume a cut turn after a restart". The repository page of the Repositories screen: the override of "resume a cut turn".
4. The runner group reads and writes through one port in the shared core, `RunnerSettings`, with a fake. With the real runner, the switches are off and read "Needs a newer runner", until question 7.1 is answered and the runner gives a way.
5. The default mode of a repository is a setting of the shared core, stored by the app. The app sends it with `thread.create`. The list of modes of a driver is a gap. Until it exists, the pick holds only "The default of the provider", and the app sends no mode. The fake source can give a list of modes, so the pick is tested.
6. Notifications: the two Mac switches of section 5.14, kept locally and read by the main process. The phone and mail switches reuse the setting of today.
7. Approvals: "Ask before a push or a pull request", as today, with the line "For runs on the host."
8. Shortcut: off, with a key picker. The main process registers the key with `globalShortcut` when one is set. The key shows the window on a new thread. When `globalShortcut.register` gives `false`, the line "This key is in use by another app." shows under the picker, and the setting stays off.

## Why

The runner spec gives the screens of the keep-awake, "resume a cut turn" and the default mode to "the screens of a thread" (its section 8). This spec puts them in Settings instead (spec section 5.14). That row of the runner spec needs the same change. Decision 0013 keeps the screen small: only the switches that the runner and the shell need, plus the theme.

## Acceptance check

- With the fake `RunnerSettings`, a change of the keep-awake to "Also on battery" writes one change, and the screen shows it after a reload.
- With the real runner, the This Mac group shows "Needs a newer runner" and sends nothing.
- With the fake list of modes, a default mode set for a repository goes with the next `thread.create` of that repository. With no list, `thread.create` carries no mode.
- A change of the theme to Dark changes the window and the menus at once.
- A shortcut set to a key opens the window on a new thread from another app. Clearing it frees the key.
- A shortcut set to a key that a test helper holds shows "This key is in use by another app." and stays off.
- A screenshot of Settings at 1512 × 945 in light and in dark.
- `bun preflight` passes.

## Tests

1. "a runner setting changes on screen but not on the runner"
2. "the global shortcut stays taken after it is cleared"
3. "a key in use looks set but does nothing"

## Dependencies

Issue 09.
