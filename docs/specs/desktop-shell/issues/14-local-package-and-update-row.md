# The local package and the update row

Status: built in PR 476.

The package uses ad hoc signing. Developer ID signing, notarization and a live update feed wait for a release.

Wave 5. Spec: [the desktop shell](../spec.md), sections 5.6, 5.19 and 5.21.

## What

1. A package command makes an unsigned `.app` of the shell, with the web build and the runner binary inside. Issue 15 installs the runner binary outside the bundle. Pick the tool (Electron Forge or electron-builder) and give the reason in the pull request.
2. The `Info.plist` of the package holds the link scheme of section 5.19, from the one constant of issue 13 (or a placeholder until it lands).
3. The update state in the main process: none, downloading, ready. The preload gives `getUpdate()`, `onUpdate(callback)` and `restartToUpdate()`. The window shows "Restart to update" in a quiet row at the foot of the sidebar when it is ready, and the app menu has "Restart to update" and "Check for updates".
4. The feed of updates is a port with a fake. The real feed, the signature and the notarization are out of this issue (spec section 10).
5. A restart to update replaces the app only. It does not restart the runner, so no turn is cut (runner spec section 6, item 2). A newer runner inside the new app goes through the update of runner issue 07, which issue 15 calls. That update waits until no turn runs.

## Why

The UI build needs a package to test the bundled runner, the start at login and the links with the app closed, and a place in the UI for the update. Claude desktop, Ollama and Slack download an update and apply it at restart (spec section 2).

## Acceptance check

- The package command makes an `.app` that opens the window and reads the fake runner.
- The `Info.plist` of the `.app` lists the link scheme.
- With the fake feed in the ready state, the foot row and the app menu show "Restart to update".
- A restart to update with the fake feed leaves the fake runner running. Its log shows no closed stream other than the window's own.
- On a Mac, the unsigned `.app` raises an alert of issue 12. Record in the pull request whether it shows, and whether the main process logs `failed` (spec section 2). If it does not show, the Mac alerts wait on the signature (spec section 8).
- The size of the `.app` is in the pull request. Decision 0010 lists the size as not verified.
- No CI job on a macOS runner is added.
- `bun preflight` passes.

## Tests

1. "the update row shows with no update ready"
2. "an update of the app restarts the runner"

## Dependencies

Issues 01, 05 and 12 (the alert check). The update row sits in the foot of the sidebar of issue 05.
