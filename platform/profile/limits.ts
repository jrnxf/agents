// The limits of the sandbox of a run (M4 6.9). They come from the approved
// run profile of the repository, and a repository with no approved profile
// gets the platform defaults (docs/specs/run-profile/spec.md 3.4). The agent
// file names none of them.

import type { SandboxLimits } from "../sandbox/types"

export type WorkspaceLimits = Omit<SandboxLimits, "diskMb"> & {
  diskGb: number
  /** The longest time one command may take. */
  commandSec: number
}

export type Bound = { default: number; max: number }

// The platform default and maximum of each limit. The defaults are those of
// M4 6.9. M4 states one maximum, for the time of a command. The others come
// from the host of M4 3.1, with 4 live sandboxes.
export const workspaceBounds: Record<keyof WorkspaceLimits, Bound> = {
  // The default of the memory total of all sandboxes. A larger one never fits.
  memoryMb: { default: 2048, max: 8192 },
  // The processors of the host.
  cpus: { default: 2, max: 9 },
  // 4 sandboxes at this value take the 2048 processes the host allowed.
  pids: { default: 512, max: 512 },
  // 4 workspaces at this value fit the 39 GiB of disk that are free for them.
  diskGb: { default: 4, max: 9 },
  commandSec: { default: 120, max: 600 },
}

/** The limits of a run on a repository with no approved profile. */
export const defaultLimits: Readonly<WorkspaceLimits> = Object.freeze({
  memoryMb: workspaceBounds.memoryMb.default,
  cpus: workspaceBounds.cpus.default,
  pids: workspaceBounds.pids.default,
  diskGb: workspaceBounds.diskGb.default,
  commandSec: workspaceBounds.commandSec.default,
})
