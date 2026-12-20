# The keys and the menus

Wave 5. Spec: [the desktop shell](../spec.md), sections 5.16 and 5.17.

## What

1. One key table in `web/` with each key of section 5.16, ⌘⌥A for "Needs you" among them. The palette, the key list (⌘/) and the menus read it.
2. One-key keys (j, k) work only outside a text field and with no layer open, through `isShortcut` of today. No product source gives j and k for a list of chats. They are a pick of the spec.
3. Esc closes the top layer, in the order of section 5.16: dialog, menu, palette, full list, the "Needs you" filter, Workspace screen.
4. The menu bar of the main process: the app menu, File, Edit, View, Go, Window, Help, as section 5.17 says. View holds "Needs you" with ⌘⌥A. A menu item that the web UI does sends one message to the window through `onMenu` of the preload. The Go items open the routes that issue 05 made. Reload and the developer tools show only in a dev build.
5. The row menu (Base UI `Menu`), on ⋯ and on right-click, on a thin row and a band: Open, Rename, Copy link, Archive (`thread.update`), Delete (`thread.delete`, after a confirm dialog). Snooze and Dismiss for a host thread only.
6. The Archived view: the list of archived threads, opened from the palette entry "Archived threads" of issue 08. Its row menu has Unarchive (`thread.update` with `archived` off) in place of Archive. Esc goes back to the list.
7. The Dock menu: New thread, and at most 5 threads that need you, from `setNeedsYou` of issue 12. A click on a thread opens the window on it.
8. The key list (⌘/): a dialog of the table, grouped by place.

## Why

A key, its menu item and its line in the key list must agree. One table keeps them from drifting apart. An archived thread with no way back is lost to the owner, so the Archived view gives the undo.

## Acceptance check

- For each key of the table, a press through `chrome-devtools-axi` does its action, and the menu item of the same action shows the same key.
- j and k in the composer type letters and do not move the mark.
- Esc with the palette open over the full list closes the palette only. Esc with the "Needs you" filter on and no layer open clears the filter.
- Delete from the row menu asks first, then sends one `thread.delete` to the fake runner.
- Archive on a row, then Unarchive in the Archived view, sends two `thread.update` commands to the fake runner, and the row comes back to the list.
- With 2 threads that need you, the Dock menu that the main process builds lists New thread and those 2 threads. A unit test reads the menu template.
- `bun preflight` passes.

## Tests

1. "a key works but its menu item shows another key"
2. "j typed in a text field moves the list"
3. "Esc closes two layers at once"
4. "delete runs with no confirm"
5. "an archived thread cannot come back"

## Dependencies

Issues 02, 05 and 06. The Go items need only the routes of issue 05, not the screens of issue 09.
