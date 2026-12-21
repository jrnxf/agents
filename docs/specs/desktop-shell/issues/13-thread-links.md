# Links into a thread

Status: built in PR 480.

The `agents://` scheme is temporary. Opening a link with the app closed still needs a check.

Wave 6. Spec: [the desktop shell](../spec.md), section 5.19.

## What

1. The scheme name is one constant in `desktop/`. It is a placeholder until the task of the final name sets it (decision 0014, item 7).
2. The main process registers the scheme (`app.setAsDefaultProtocolClient` and the `open-url` event). The scheme is in the `Info.plist` of the package of issue 14. macOS needs that entry.
3. Three forms only: `<scheme>://threads/<thread id>`, `<scheme>://threads/new`, `<scheme>://settings`. Anything else opens the window with no action.
4. The main process checks that the id has the shape of a thread id, then tells the window to go to `/threads/<id>` through `onGo` of issue 12.
5. A link never sends a command and never fills the composer.
6. A thread that no source knows opens the list with "No such thread on this Mac or the hub."
7. A link that arrives while the app is closed opens the app on that thread. This works only in the package. A dev build opens a link only while it runs.

## Why

A link from an alert, the phone or a note should open the thread on the Mac. Claude and Codex give one link form for a conversation (spec section 2). A link that did more than open a place gave GitHub Desktop a remote code execution bug in 2017.

## Acceptance check

- With the package of issue 14, `open '<scheme>://threads/<id of a fixture thread>'` opens the window on that thread, with the app open and with it closed.
- A link with a path outside the three forms opens the window and does nothing else.
- A link with `?prompt=` or any query is read as the bare form. The composer stays empty.
- `bun preflight` passes.

## Tests

1. "a link runs a command"
2. "a link fills the composer"
3. "a link with a bad id crashes the router"

## Dependencies

Issues 01, 12 and 14.
