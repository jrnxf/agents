// The profile of one run (docs/specs/run-profile/spec.md 3.3, 3.4, 3.7). A
// new run, a retry and a follow-up take the current approved profile of their
// repository. A resume keeps the profile of its run: its workspace row names
// the hash. A run never reads the profile files of its own workspace.

import { getApprovedProfile, getProfile } from "../db/profiles"
import { currentProfileFiles } from "../db/run-profiles"
import { getWorkspace } from "../db/workspaces"
import { defaultLimits, type WorkspaceLimits } from "./limits"
import { checkProfileFiles, type ProfileFiles, type ProfileRead } from "./load"
import { profileLimits } from "./schema"

import type { Db } from "../db/pool"

export type RunProfile = {
  /** The hash of the approved profile, or null for the platform defaults. */
  hash: string | null
  limits: Readonly<WorkspaceLimits>
}

/** A run on a repository with no approved profile. */
export const defaultRunProfile: RunProfile = Object.freeze({
  hash: null,
  limits: defaultLimits,
})

/**
 * The limits of approved profile files. The approval checked the files, so
 * a failed check here is a bug or a schema change, and the run must not
 * start with other limits than the owner approved.
 */
export function limitsOfFiles(files: ProfileFiles): WorkspaceLimits {
  const read = checkProfileFiles(files)
  if (read.kind !== "valid") {
    throw new Error(
      `The approved run profile no longer passes its check: ${read.kind === "invalid" ? read.reasons.join("; ") : read.kind}`,
    )
  }
  return profileLimits(read.profile)
}

/** The current approved profile of a repository, or the defaults. */
export async function currentRunProfile(
  db: Db,
  repository: string,
): Promise<RunProfile> {
  const approved = await getApprovedProfile(db, repository)
  if (approved === null) return defaultRunProfile
  return { hash: approved.hash, limits: limitsOfFiles(approved) }
}

/**
 * The profile of a copy of a workspace: the copy goes to a new run, so it
 * takes the current one (3.3). An old workspace row has no repository, so the
 * agent or the run names it.
 */
export async function copyRunProfile(
  db: Db,
  ...repositories: (string | null | undefined)[]
): Promise<RunProfile> {
  const repository = repositories.find((name) => name != null)
  if (repository == null) return defaultRunProfile
  return currentRunProfile(db, repository)
}

/**
 * The profile that a workspace row names. The foreign key of the row keeps
 * the approval, so a missing one is a broken database.
 */
export async function pinnedRunProfile(
  db: Db,
  repository: string,
  hash: string | null,
): Promise<RunProfile> {
  if (hash === null) return defaultRunProfile
  const approved = await getProfile(db, repository, hash)
  if (approved === null) {
    throw new Error(
      `The run profile ${hash.slice(0, 12)} of ${repository} is not in the database.`,
    )
  }
  return { hash, limits: limitsOfFiles(approved) }
}

/**
 * The profile of a run before its sandbox starts: the one of its workspace
 * row, or for a run with no row yet, the current one of its repository. A
 * run with no repository gets the defaults: its start fails later for the
 * missing repository.
 */
export async function runProfileOf(
  db: Db,
  run: { id: string; repository: string | null },
): Promise<RunProfile> {
  const row = await getWorkspace(db, run.id)
  const repository = row?.repository ?? run.repository
  if (repository === null) return defaultRunProfile
  if (row !== null) return pinnedRunProfile(db, repository, row.profileHash)
  return currentRunProfile(db, repository)
}

/**
 * The memory that a new sandbox can have, in MB: the platform default and
 * the memory of each current approved profile. None when no agent has a
 * workspace. A profile that no longer passes its check is left out.
 */
export async function runMemoryMb(
  db: Db,
  registry: { list(): readonly { kind: string; workspace?: unknown }[] },
): Promise<number[]> {
  const sandboxed = registry
    .list()
    .some((entry) => entry.kind === "agent" && entry.workspace !== undefined)
  if (!sandboxed) return []
  const memory = [defaultLimits.memoryMb]
  for (const files of await currentProfileFiles(db)) {
    const read = checkProfileFiles(files)
    if (read.kind === "valid") memory.push(profileLimits(read.profile).memoryMb)
  }
  return memory
}

/**
 * What the transcript says about the profile of a new run (3.7), or null
 * when the run gets the profile that the default branch holds.
 */
export type ProfileNotice = "none" | "waiting" | "changed"

export function profileNotice(
  hash: string | null,
  head: ProfileRead,
): ProfileNotice | null {
  if (hash === null) return head.kind === "none" ? "none" : "waiting"
  return head.kind !== "none" && head.hash === hash ? null : "changed"
}
