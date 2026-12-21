# The keys and the menus

Status: built in PR 486.

The Dock menu and the global shortcut still need a check with another app in front.

Wave 6. Spec: [the desktop shell](../spec.md), sections 5.16 and 5.17.

## What

1. One key table in `web/` with each key of section 5.16. The palette, the key list (⌘/) and the menus read it. It takes over the keys that issues 06 (⌘⇧L), 07 (⌘⌥A) and 08 bound themselves.
2. One-key keys (j, k, S) work only outside a text field and with no layer open, through `isShortcut` of today. No product source gives j, k and S for a list of chats. They are a pick of the spec.
3. Esc closes the top layer, in the order of section 5.16: dialog, menu, palette, full list, the "Needs you" filter, Workspace screen.
4. The menu bar of the main process: the app menu, File, Edit, View, Go, Window, Help, as section 5.17 says. View holds "Needs you" with ⌘⌥A. A menu item that the web UI does sends one message to the window through `onMenu` of the preload. The Go items open the routes that issue 05 made. Reload and the developer tools show only in a dev build.
5. The row menu (Base UI `Menu`), on ⋯ and on right-click, on a thin row and a band: Open, Rename, Copy link, Snooze, Dismiss, Archive (`thread.update`), Delete (`thread.delete`, after a confirm dialog). The menu is the same on both kinds of thread.
6. Snooze and Dismiss, as spec section 5.17 says. Snooze is one item, "Snooze until tomorrow" (09:00, key `S`), and "Wake now" on a snoozed row. A host thread writes to the host API. A Mac thread sets the snooze of the shared core (issue 04). Dismiss writes to the host API for a host thread. For a Mac thread, it sends `thread.update` with `archived`, as Archive does.
7. The Archived view: the list of archived threads, opened from the palette entry "Archived threads" of issue 08. Its row menu has Unarchive (`thread.update` with `archived` off) in place of Archive. Esc goes back to the list.
8. The Dock menu: New thread, and at most 5 threads that need you, from `setNeedsYou` of issue 12. A click on a thread opens the window on it.
9. The key list (⌘/): a dialog of the table, grouped by place.

## Why

A key, its menu item and its line in the key list must agree. One table keeps them from drifting apart. An archived thread with no way back is lost to the owner, so the Archived view gives the undo.

## Acceptance check

- For each key of the table, a press through `chrome-devtools-axi` does its action, and the menu item of the same action shows the same key.
- j and k in the composer type letters and do not move the mark.
- Esc with the palette open over the full list closes the palette only. Esc with the "Needs you" filter on and no layer open clears the filter.
- The menu checks run on the fake source of the thread screens (spec section 5.23). The fake runner of issue 02 proves only the commands, through its log.
- Delete from the row menu asks first, then sends one `thread.delete` to the fake runner.
- "Snooze until tomorrow" on a Mac thread that needs you takes it out of the "Needs you" count, and sends nothing to the fake runner. Dismiss on a Mac thread sends one `thread.update` with `archived`.
- Archive on a row, then Unarchive in the Archived view, sends two `thread.update` commands to the fake runner.
- On the fake source of the thread screens, Archive takes the row out of the list and into the Archived view, and Unarchive brings it back. This needs the fake source to apply `thread.update` with `archived` (a line for thread screens issue 05). Until that lands, this check waits, and the pull request says so.
- With 2 threads that need you, the Dock menu that the main process builds lists New thread and those 2 threads. A unit test reads the menu template.
- `bun preflight` passes.

## Tests

1. "a key works but its menu item shows another key"
2. "j typed in a text field moves the list"
3. "Esc closes two layers at once"
4. "delete runs with no confirm"
5. "an archived thread cannot come back"

## Dependencies

Issues 02, 05, 06, 08 (the palette entry "Archived threads") and 12 (`setNeedsYou` for the Dock menu). The Go items need only the routes of issue 05, not the screens of issue 09.
