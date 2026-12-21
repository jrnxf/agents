# The menu bar item

Status: built in PR 493.

Opening a thread from the menu bar and using ⌘C, ⌘V and ⌘Q in menu bar mode still need a check on screen.

Wave 8. Spec: [the desktop shell](../spec.md), sections 5.2, 5.14 and 5.17. The owner's answer of 2026-12-20 (spec section 7).

## What

1. The row "Show the app in" in General of Settings: Dock (the default), Menu bar, Both. The window calls `setShowIn(where)` of the preload. The main process keeps the value in its own file and applies it at start.
2. Dock and Both set the activation policy `regular`. Menu bar sets `accessory`, so the app has no Dock icon.
3. Menu bar and Both show a `Tray` item. A `Tray` needs an image at creation, so the bundle holds a template image for it (`setTemplateImage(true)`). The icon stays in view at a count of 0. Its title is the needs-you count from `setNeedsYou` of issue 12, with no title at 0.
4. Its menu holds what the Dock menu of issue 11 holds: New thread and the threads that need you, at most 5. Then "Show the window" and "Quit". A click on a thread opens the window on it through `onGo`.
5. A click on the menu bar item opens its menu only. "Show the window" in the menu shows the window when it is hidden.
6. Prove that ⌘C, ⌘V and ⌘Q work in the window with the policy `accessory`, which has no menu bar. If they do not, name the fix in the pull request. Check it with `osascript` key presses to the window, or record that no automated check exists.

## Why

The owner picked a setting with the Dock, the menu bar, or both. ChatGPT offers the same setting (spec section 2). The menu bar item gives the needs-you count and the threads with no Dock icon.

## Acceptance check

- A fresh profile shows the Dock icon and no menu bar item.
- A unit test of the main process sets each value. It spies on `app.setActivationPolicy`, because Electron has no getter for the policy, and it reads whether a `Tray` exists: Dock gives `regular` and no `Tray`, Menu bar gives `accessory` and a `Tray`, Both gives `regular` and a `Tray`.
- With the fake runner and 3 threads that need you, `tray.getTitle()` reads "3". At 0 it reads "".
- The unit tests of this issue mock the `electron` module, as issue 01 does, and run on Linux. Record the macOS check on a Mac in the pull request.
- The `Tray` menu that the main process builds lists New thread, the 3 threads, "Show the window" and "Quit". A test calls the click of a thread item, and `chrome-devtools-axi` reads the URL of that thread in the window.
- With Menu bar, after the window closes, a call of the "Show the window" item of the `Tray` menu shows the window again. The `Tray` sets no `click` handler that shows the window.
- The value survives a restart of the app.
- `bun preflight` passes.

## Tests

1. "the menu bar count differs from the Dock badge"
2. "Menu bar mode leaves no way to show the window"
3. "the setting is lost at restart"

## Dependencies

Issues 10, 11 and 12.
