# The settings screens

Wave 7. Spec: [the desktop shell](../spec.md), section 5.14. The owner's answers of 2026-12-20 set the runner settings home and the global shortcut (spec section 7).

## What

The shell owns these screens. The thread screens own the mode pick inside a thread.

1. The Settings screen of the Workspace, with the groups of section 5.14: General, This Mac, Notifications, Approvals, Shortcut. Issue 16 adds the row "Show the app in" to General.
2. General: the theme (Light, Dark, System), "Where a new thread runs" (a setting of the shared core), "Open the app at login" (off, through `getOpenAtLogin` and `setOpenAtLogin` of the preload to `setLoginItemSettings` of the app).
3. This Mac: the keep-awake (Off, On power only, Also on battery) and "Resume a cut turn after a restart". The repository page of the Repositories screen: the override of "resume a cut turn". The browser build hides this group.
4. The runner group reads and writes through one port in the shared core, `RunnerSettings`, with a fake. The owner answered that these settings live on the runner, behind a settings path. That path is a gap that the protocol spec must close (spec section 5.24). With the real runner, the switches are off and read "Needs a newer runner" until the path exists.
5. The repository page: "New threads run on" (Use the default, This Mac, Host), a setting of the shared core for each repository. It overrides "Where a new thread runs" for that repository. The new thread page reads it for the default of the place chip.
6. The repository page: the default mode, a setting of the shared core, stored by the app. `thread.create` requires a mode, so the app always sends one by name. "The default of the provider" sends the default mode of the provider. The list of modes of a driver is a gap. Until it exists, the pick reads the fixed provider list of the thread screens (its issue 06, in `chat/client`).
7. Notifications: the two Mac switches of section 5.14, kept locally in the window. Their defaults are the owner's answer: "needs you" on, a turn end only in the background. The phone and mail switches reuse the setting of today.
8. Approvals: "Ask before a push or a pull request", as today, with the line "For runs on the host."
9. Shortcut: off, with a key picker. The window calls `setShortcut(key)` of the preload, and the main process registers the key with `globalShortcut`. The key shows the window on a new thread, through `onGo`. When the register call gives `false`, the line "This key is in use by another app." shows under the picker, and the setting stays off.

## Why

The runner spec gives the screens of the keep-awake, "resume a cut turn" and the default mode to "the screens of a thread" (its section 8). This spec puts them in Settings instead (spec section 5.14). That row of the runner spec needs the same change. Decision 0013 keeps the screen small: only the switches that the runner and the shell need, plus the theme. The thread screens spec reads "New threads run on" for the place chip, so the setting needs a home.

## Acceptance check

- With the fake `RunnerSettings`, a change of the keep-awake to "Also on battery" writes one change, and the screen shows it after a reload.
- With the real runner, the This Mac group shows "Needs a newer runner" and sends nothing.
- A repository set to "Host" in "New threads run on" makes the place chip of a new thread in that repository start on Host, while "Where a new thread runs" is This Mac.
- A default mode set for a repository goes with the next `thread.create` of that repository. With no driver list, `thread.create` carries the provider's default mode by name.
- A change of the theme to Dark changes the window and the menus of issue 11 at once.
- A shortcut set to a key opens the window on a new thread from another app. Clearing it frees the key.
- A shortcut set to a key that a test helper holds shows "This key is in use by another app." and stays off.
- A screenshot of Settings at 1512 × 945 in light and in dark.
- `bun preflight` passes.

## Tests

1. "a runner setting changes on screen but not on the runner"
2. "a repository override of where new threads run is lost"
3. "the global shortcut stays taken after it is cleared"
4. "a key in use looks set but does nothing"

## Dependencies

Issues 09, 11 and 12 (`onGo`). The thread screens issue 06, for the fixed provider list of modes. The global shortcut is built here, not in issue 01.
