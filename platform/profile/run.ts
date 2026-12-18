// The profile of one run (docs/specs/run-profile/spec.md 3.3, 3.4, 3.7). A
// new run, a retry and a follow-up take the current approved profile of their
// repository. A resume keeps the profile of its run: its workspace row names
// the hash. A run never reads the profile files of its own workspace.

import {
  getApprovedProfile,
  getProfile,
  listApprovedProfiles,
} from "../db/profiles"
import { getWorkspace, type RunWorkspace } from "../db/workspaces"
import { defaultLimits, type WorkspaceLimits } from "./limits"
import { checkProfileFiles, type ProfileFiles, type ProfileRead } from "./load"
import { profileLimits, type CheckStep } from "./schema"

import type { Db } from "../db/pool"

export type RunProfile = {
  /** The hash of the approved profile, or null for the platform defaults. */
  hash: string | null
  limits: Readonly<WorkspaceLimits>
  /** The steps of the check (3.5). Empty with no approved profile. */
  check: readonly CheckStep[]
  /** The paths that the check depends on (`checkFiles`). */
  checkFiles: readonly string[]
  /**
   * The approved image file (`.agents/Containerfile`), or null: the run then
   * starts from the base image (3.1, 3.6).
   */
  containerfile: string | null
}

/** A run on a repository with no approved profile. */
export const defaultRunProfile: RunProfile = Object.freeze({
  hash: null,
  limits: defaultLimits,
  check: Object.freeze([]),
  checkFiles: Object.freeze([]),
  containerfile: null,
})

/**
 * An approved profile that the run must not start with: it no longer passes
 * its check, or its row is gone. A later try gives the same answer, so the
 * run fails. Any other error, such as a database error, is not this one.
 */
export class RunProfileError extends Error {
  override name = "RunProfileError"
}

/**
 * The limits and the check of approved profile files. The approval checked
 * the files, so a failed check here is a bug or a schema change, and the run
 * must not start with other limits than the owner approved.
 */
export function profileOfFiles(
  files: ProfileFiles & { repository: string },
): Omit<RunProfile, "hash"> {
  const read = checkProfileFiles(files)
  if (read.kind !== "valid") {
    const why = read.kind === "invalid" ? read.reasons.join("; ") : read.kind
    throw new RunProfileError(
      `The approved run profile of ${files.repository} no longer passes its check, so the run must not start: ${why}. Approve the profile again.`,
    )
  }
  return {
    limits: profileLimits(read.profile),
    check: read.profile.check ?? [],
    checkFiles: read.profile.checkFiles ?? [],
    containerfile: files.containerfile,
  }
}

/**
 * The repository of a run with a workspace (M4 6.15): of its workspace row,
 * else of the row that it copies, else of the agent file, else of its start.
 * A fixed repository wins over the start, so a run that queued before the
 * agent file changed clones the new one. A row from before its record has
 * none. Admission, the open of the workspace, the copy check and the run list
 * all use this one order, so they read the same profile.
 */
export function runRepository(
  row: Pick<RunWorkspace, "repository"> | null | undefined,
  agentRepository: string | null | undefined,
  runRepository: string | null | undefined,
): string | null {
  return row?.repository ?? agentRepository ?? runRepository ?? null
}

/** The current approved profile of a repository, or the defaults. */
export async function currentRunProfile(
  db: Db,
  repository: string,
): Promise<RunProfile> {
  const approved = await getApprovedProfile(db, repository)
  if (approved === null) return defaultRunProfile
  return { hash: approved.hash, ...profileOfFiles(approved) }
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
    throw new RunProfileError(
      `The run profile ${hash.slice(0, 12)} of ${repository} is not in the database, so the run must not start.`,
    )
  }
  return { hash, ...profileOfFiles(approved) }
}

/**
 * The profile of a run whose workspace row is `row`: the one that the row
 * names, or with no row yet, the current one of the repository. With no
 * repository, the defaults: the open fails later for the missing one.
 */
export function profileOfRow(
  db: Db,
  row: Pick<RunWorkspace, "profileHash"> | null,
  repository: string | null,
): Promise<RunProfile> {
  if (repository === null) return Promise.resolve(defaultRunProfile)
  if (row !== null) return pinnedRunProfile(db, repository, row.profileHash)
  return currentRunProfile(db, repository)
}

/** The rows and the repository of a run with a workspace. */
export type RunWorkspaceRows = {
  /** The workspace row of the run, or null before its first open. */
  known: RunWorkspace | null
  /** The row of the run that a new run copies, or null. */
  source: RunWorkspace | null
  repository: string | null
}

/** Reads the rows of a run and picks its repository with runRepository. */
export async function runWorkspaceRows(
  db: Db,
  run: { id: string; repository?: string | null },
  agentRepository: string | null | undefined,
  copyFrom: string | null | undefined,
): Promise<RunWorkspaceRows> {
  const known = await getWorkspace(db, run.id)
  const source =
    known === null && copyFrom != null ? await getWorkspace(db, copyFrom) : null
  return {
    known,
    source,
    repository: runRepository(known ?? source, agentRepository, run.repository),
  }
}

/**
 * The profile of a run before its sandbox starts, with its repository. A
 * resume and a recovery keep the profile of their row. A new run, a retry
 * and a follow-up take the current approved one of the repository (3.3).
 */
export async function runProfileOf(
  db: Db,
  run: { id: string; repository: string | null },
  agentRepository: string | null | undefined,
  copyFrom: string | null | undefined,
): Promise<{ profile: RunProfile; repository: string | null }> {
  const rows = await runWorkspaceRows(db, run, agentRepository, copyFrom)
  return {
    profile: await profileOfRow(db, rows.known, rows.repository),
    repository: rows.repository,
  }
}

/**
 * The profile of a copy of the workspace of `run`: the copy goes to a new
 * run, so it takes the current one of the repository (3.3). `row` is the
 * workspace row of `run`, the row that the new run copies.
 */
export function copyRunProfile(
  db: Db,
  row: Pick<RunWorkspace, "repository">,
  agentRepository: string | null | undefined,
  run: { repository: string | null },
): Promise<RunProfile> {
  return profileOfRow(
    db,
    null,
    runRepository(row, agentRepository, run.repository),
  )
}

/** What runMemoryMb reads: the agents of the registry. */
export type MemoryRegistry = {
  list(): readonly {
    kind: string
    workspace?: { repository?: string | null }
  }[]
}

/**
 * The memory that a new sandbox can have, in MB: the platform default and
 * the memory of the current approved profile of each repository that an
 * agent can run on. None when no agent has a workspace. A profile that no
 * longer passes its check is left out. The limits of a hash never change, so
 * they are kept by hash. A database error gives the default alone: the
 * machine page must not fail for it.
 */
export function createRunMemory(
  db: Db,
  registry: MemoryRegistry,
): () => Promise<number[]> {
  const byHash = new Map<string, number | null>()
  return async () => {
    const sandboxed = registry
      .list()
      .flatMap((entry) =>
        entry.kind === "agent" && entry.workspace !== undefined
          ? [entry.workspace]
          : [],
      )
    if (sandboxed.length === 0) return []
    const memory = [defaultLimits.memoryMb]
    // An agent with no fixed repository can run on any of them.
    const fixed = sandboxed.every((workspace) => workspace.repository != null)
    const repositories = fixed
      ? sandboxed.flatMap((workspace) =>
          workspace.repository == null ? [] : [workspace.repository],
        )
      : undefined
    let approved: Awaited<ReturnType<typeof listApprovedProfiles>>
    try {
      approved = await listApprovedProfiles(db, repositories)
    } catch {
      return memory
    }
    for (const profile of approved) {
      let mb = byHash.get(profile.hash)
      if (mb === undefined) {
        const read = checkProfileFiles(profile)
        mb = read.kind === "valid" ? profileLimits(read.profile).memoryMb : null
        byHash.set(profile.hash, mb)
      }
      if (mb !== null) memory.push(mb)
    }
    return memory
  }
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
