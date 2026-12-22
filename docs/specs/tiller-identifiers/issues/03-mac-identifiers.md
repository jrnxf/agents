# The Mac identifiers

Status: not started.

Spec: [the tiller identifiers](../spec.md), sections 5.3, 5.4 and 5.5.

## What

1. `APP_NAME` becomes `tiller` and `APP_ID` becomes `com.github.jrnxf.tiller` (`desktop/identity.ts`). `APP_BUNDLE_ID` in `runner/launchd/plist.ts:25` follows. The Electron `userData` folder becomes `~/Library/Application Support/tiller`.
2. `LINK_SCHEME` becomes `tiller` (`chat/protocol/link-scheme.ts:3`). No code reads the old `agents://` prefix.
3. The launch agent label becomes `com.github.jrnxf.tiller.runner`. `OLD_LABELS` becomes `["com.github.jrnxf.agents.runner"]`.
4. `RUNNER_DATA_FOLDER` names `tiller` (`chat/protocol/runner.ts:13`), and the log folder becomes `Library/Logs/tiller` (`runner/launchd/paths.ts:17`).
5. The binary becomes `tiller-runner`, in `runner/launchd/paths.ts:29`, `desktop/main/runner.ts:38`, `desktop/scripts/package.ts` and `scripts/build-runner.ts`. The temporary prefixes become `tiller-runner-cli-` and `tiller-runner-shells-`.
6. Change the tests and the fixture path that name these values (spec section 5.5), `docs/desktop.md` and the line in `AGENTS.md` that names `Agents.app`.

## Why

The bundle id, the scheme and the label reach other machines once a build leaves the Mac (decision 0014, item 7). No build has left the Mac yet, so the change costs one install.

## Acceptance check

- `bun run desktop:package` makes `build/desktop/tiller.app`. Its `Info.plist` holds `CFBundleIdentifier` `com.github.jrnxf.tiller` and the URL scheme `tiller`.
- On a test user folder, the packaged app opens, installs `com.github.jrnxf.tiller.runner`, and writes its data to `Application Support/tiller` and its logs to `Logs/tiller`.
- An install with an old plist of `com.github.jrnxf.agents.runner` boots it out and removes the plist.
- The menu bar shows `tiller` in lower case.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "an install leaves the old launch agent running" (one case in `runner/launchd/agent.test.ts` with the old label in `OLD_LABELS`, if the current tests do not already cover a non-empty list).

## Dependencies

None. Lands with issues 01 and 02 before the tag `v0.2.0-pre.1`. Issue 04 needs it.
