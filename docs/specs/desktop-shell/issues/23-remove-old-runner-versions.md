# The remote install keeps every old runner version

Status: built in the PR of branch `fix/remove-old-runner-versions`. Found in the review of PR 816.

Spec: [the desktop shell](../spec.md), section 5.26, a machine over SSH (the install).

## What happens

The install script puts the runner binary of each app version in its own folder: `$HOME/.tiller/runner/versions/<version>/tiller-runner` (`desktop/main/remote/install.ts:195-196`). It never removes the folder of an older version. So each app update adds one more folder on each remote machine.

The review of PR 816 put each binary at about 200MB. Not measured here.

## Why

The disk of a small home server or a VPS fills over time with binaries that no runner uses.

## What to do

After a new version starts and answers, remove each folder under `versions/` except the new version and the one before it. Keep the previous version, so a step back works with no download. Never remove the folder of a runner that still runs.

## Acceptance check

- After three installs of three versions, the host holds two version folders: the newest and the one before it.
- A runner that runs from an older folder keeps its folder until it stops.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

One test of the install script in `desktop/main/remote/install.test.ts`, bug name "each install keeps every old runner version on the host".

## How it was built

- The install script runs `start --json` and keeps its exit code, in place of `exec`. The runner gets no stdout of its own (`stdio: ignore`), so the capture ends when `start` ends. Basis: read, `runner/remote/start.ts`.
- "The one before it" is the newest other folder by time (`ls -t`) that holds a binary. An install touches its folder, so this is the version installed before. The folder of a failed install holds no binary, so it does not count. A step back from 0.1.0-pre.3 to 0.1.0-pre.2 keeps pre.3. Semver order would remove pre.3 and make the next step forward download again. Basis: the test.
- A runner that runs keeps its folder: the folder of the `binary` of the start line, and on Linux each folder whose binary is the `/proc/<pid>/exe` of a process. macOS has no `/proc`, so there only the start line counts. Basis: the tests, on a Mac and on a Linux host.
- A start that does not come up removes nothing. Neither does a start line with `managed: "other"` or `binary: null`: that runner may run from any folder, and macOS has no `/proc` to tell which.

## Dependencies

None.

<!--
Sources of each fact:
- The versions folder and no removal: read, desktop/main/remote/install.ts:6, :190-230 and :281 on origin/main 78884c641.
- About 200MB each: from the review of PR 816. Not measured here.
-->
