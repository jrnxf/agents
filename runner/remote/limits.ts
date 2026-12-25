// The time limits of `start --json` and `stop --json` that the desktop shell
// needs too. This file has no imports, so the launch agent door
// (runner/launchd/index.ts) can pass it to the main process of Electron.

/** How long `stop` waits, as `TimeoutStopSec=30` of the service (spec 5.18). */
export const STOP_WAIT_MS = 30_000
