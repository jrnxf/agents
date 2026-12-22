# Move the install on the owner's Mac

Status: not started. Waits on issue 03 and the owner's go.

Spec: [the tiller identifiers](../spec.md), section 7.1.

## What

A move by hand, once, in this order. No migration code ships.

1. Build the package of issue 03 with `bun run desktop:package`.
2. Count the stored links with the old scheme in the runner store (`agents://threads/` in the entry bodies). If the count is not 0, stop and ask the owner.
3. Quit `Agents.app`. Boot out `com.github.jrnxf.agents.runner` if it is loaded. Check that no `agents-runner` process runs.
4. Check that `~/Library/Application Support/tiller` and `~/Library/Logs/tiller` do not exist. If one exists, stop and ask the owner.
5. Move `~/Library/Application Support/agents` to `~/Library/Application Support/tiller`, and `~/Library/Logs/agents` to `~/Library/Logs/tiller`.
6. Install `tiller.app` in `/Applications` and open it. It installs the new launch agent and removes the old plist.
7. Remove `runner/bin/agents-runner` from the moved folder, `~/Library/Preferences/com.github.jrnxf.agents.plist`, and `Agents.app` (to the Trash).

## Why

The new app name and bundle id give the app a new data folder and a new log folder (spec section 5.3). One install exists, so a move by hand costs less than migration code. Ferdium shipped no move, and its users lost their setup.

## Acceptance check

- `tiller.app` shows the same 6 threads, the same settings and the same theme as before.
- `launchctl print gui/<uid>/com.github.jrnxf.tiller.runner` shows the job running. No job with the old label is loaded.
- No folder named `agents` is left in `~/Library/Application Support` or `~/Library/Logs`.

## Tests

None. It is a one-time move.

## Dependencies

Issue 03, and the owner's go. The owner grants alerts to the new app when macOS asks.
