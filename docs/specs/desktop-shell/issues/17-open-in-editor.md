# Open in the editor

Status: built.

Spec: [the desktop shell](../spec.md), sections 5.1 and 5.3, and [thread screens](../../thread-screens/spec.md), sections 5.2 and 5.11.

## What

1. Two preload calls, `listEditors()` and `openInEditor({ thread, editor, path?, line?, base? })`, in a feature of their own (`desktop/main/editor.ts`), behind the origin check of each IPC handler.
2. `listEditors()` asks the system which app opens each scheme of a fixed table: `vscode`, `vscode-insiders`, `cursor` and `zed` (`app.getApplicationInfoForProtocol`). It gives the name and the icon of each installed app, once per app, then Finder.
3. `openInEditor` takes the folder of the thread from `GET /v1/threads` on the socket of the runner of this Mac. A thread that the runner does not list (a thread of another runner, a copy from the hub) opens nothing. It never takes a folder from the window.
4. The top of the work tree is the first folder up from that folder that holds a `.git` entry. The main process runs no git: a repository can set a program in its config. A Changes row names a path from the top (`base: "top"`), a link in a message a path from the folder (`base: "folder"`).
5. The real path of the file must exist and stay inside the real path of the top. So a `..` part, an absolute path elsewhere and a symbolic link out of the work tree open nothing.
6. The editor URL is `<scheme>://file/<path>`, with `/` at the end for a folder and `:<line>` for a line. Each part of the path is encoded, so a `#`, a `?` or a `%` in a name opens that file. The VS Code docs give this form. Cursor takes the same form. Zed reads `zed://file/<path>`, but no source gives its line part.
7. Finder shows the item with `shell.showItemInFolder`. It never uses `shell.openPath`, which runs a `.command` file or starts a folder named like an app.
8. The web UI: the split button "Open" in the top bar, the "Open" button of a file row of Changes, a link in a message that names a file, and ⌘O (`open-in-editor` of the key table). The app used last is the default, else the first of the list, as T3 Code does it. Only the shell shows them, for a thread of this Mac.

## Why

Claude Code desktop, the Codex app, Conductor, Orca and Emdash each open the folder of a thread in an editor. Claude Code desktop and Orca name VS Code, Cursor and Zed. The window cannot start an app: `openExternal` takes only `https:` and `mailto:` (spec section 5.3), so the main process builds the URL.

## Not in this issue

- **The first changed line of a Changes file.** A Changes row opens its file with no line. The Changes list sends no line numbers, and adding them changes chat/protocol and `runner/thread/changes.ts`. A row of its own follows.
- More editors (Xcode, Windsurf, the JetBrains apps). No product of the survey lists them.
- A live check with a real editor: no source names a way to read which file an editor opened.

## Acceptance check

- `desktop/main/editor.test.ts` passes, with the fake runner and the fake `electron`.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "an open call opens a file outside the thread's work tree"
2. "an editor URL opens another file than the one named"

## Dependencies

Issue 01 (the preload and the origin check). Runner issue 08 (`GET /v1/threads` with the place of each thread).
