# The local package and the update row

Wave 4. Spec: [the desktop shell](../spec.md), sections 5.19 and 5.21.

## What

1. A package command makes an unsigned `.app` of the shell, with the web build and the runner inside. Pick the tool (Electron Forge or electron-builder) and give the reason in the pull request.
2. The `Info.plist` of the package holds the link scheme of section 5.19, from the one constant of issue 13 (or a placeholder until it lands).
3. The update state in the main process: none, downloading, ready. The window shows "Restart to update" in a quiet row at the foot of the sidebar when it is ready, and the app menu has "Restart to update" and "Check for updates".
4. The feed of updates is a port with a fake. The real feed, the signature and the notarization are out of this issue (spec section 10).
5. A restart to update stops the app, replaces it, and starts the runner agent again, so the runner's restart rule runs.

## Why

The UI build needs a package to test the bundled runner, the start at login and the links with the app closed, and a place in the UI for the update. Claude desktop, Ollama and Slack download an update and apply it at restart (spec section 2).

## Acceptance check

- The package command makes an `.app` that opens the window and reads the fake runner.
- The `Info.plist` of the `.app` lists the link scheme.
- With the fake feed in the ready state, the foot row and the app menu show "Restart to update".
- The size of the `.app` is in the pull request. Decision 0010 lists the size as not verified.
- No CI job on a macOS runner is added.
- `bun preflight` passes.

## Tests

1. "the update row shows with no update ready"

## Dependencies

Issues 01 and 05. The update row sits in the foot of the sidebar of issue 05.
