# An older runner never starts on a newer store

Status: in progress. The pull request of this issue builds the runner side. The card of the Mac app and the update come later.

Spec: [the runner](../spec.md), section 5.19. Decision: [0020](../../../decisions/0020-runners-on-other-machines.md), item 4.

## What happens

The Mac app runs `tiller-runner start --json` of its own version on each host that it adds. Each version shares one store on the host. A newer runner migrates the store. When an older Mac app connects next, it starts its older runner on that store. The store guard refuses the older runner, so it fails at each start, uses up the guard of [issue 27](27-a-refused-start-restarts-without-end.md), and the host is down for every Mac.

The app also cannot tell an older runner from a newer one: the line of `start` names only the build (a commit) and the binary.

## What to do

1. The build defines `RUNNER_VERSION` from `package.json`. The build (`RUNNER_BUILD`) stays, and is only logged.
2. The run file gets `version`, optional and nullable, so the run file of an older runner still reads.
3. The line of `start --json` gets `version` (of the run file) and `order` (`Bun.semver.order` of that version against the version of `start`). `order` is null when either version is missing or is not a version.
4. Each runner with a version writes `served-version` in the data folder once it serves, only when its version is above the one in the file. Nothing removes the file while the data folder stays.
5. `start --json` reads the file just before it would start a runner. When its own version is below the served version, it starts nothing and gives `status: "down"`, `reason: "newer"` and the served `version`.
6. The Mac app reads the new fields, with defaults for an older runner, and the `newer` reason.

## Acceptance check

- With a served version above the version of `start`, `start` gives `down` and `newer` with that version, and starts no runner.
- The served-version file only goes up.
- The compiled Linux runner of CI writes the version of `package.json` to the file.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

- `start.test.ts`, bug name "an older Mac app starts an old runner on a newer store, and the host is down for every Mac".
- `start.test.ts`, bug name "a start of an old runner erases the record that guards the store".
- `start.test.ts`, bug name "the app cannot tell an older runner from a newer one, so it never updates or it downgrades".
- `install.test.ts`, in an existing case, bug name "the app reads the refusal as a line of a wrong shape".
- A line in the `runner-linux` job of CI, bug name "the version never reaches the compiled binary, so nothing is ever refused".

## Dependencies

None. The card row and the update of an older runner build on this issue.

<!--
Sources of each fact:
- Each version shares one store: read, docs/decisions/0020-runners-on-other-machines.md:37.
- The store guard refuses a store of a newer schema: read, runner/store/migrate.ts:483-503.
- The start guard: read, runner/main.ts admitStart, and runner issue 27.
- Bun.semver.order puts 0.1.0-pre.9 below 0.1.0-pre.10, and throws "Invalid SemVer" on a string that is not a version: measured, Bun 1.4.5.
- A remove keeps the data folder with the store: read, desktop/main/remote/install.ts REMOVE_SCRIPT.
-->
