// The run profile that the service last read at the head of the default
// branch of each repository (docs/specs/run-profile/spec.md 3.2, migration
// 0080). A head profile that differs from the approved one waits for the
// owner, and the sidebar lists it under Needs you.

import { and, desc, eq, isNull, ne, or } from "drizzle-orm"

import { run, type Db } from "./pool"
import { profileHeads, repositoryProfiles } from "./schema"

export type ProfileHeadState = "none" | "valid" | "invalid"

/** What one read of the head found. */
export type ProfileHeadRead = {
  /** The repository as the service read it, `owner/name`. */
  repository: string
  commit: string
  state: ProfileHeadState
  /** Null for no profile, and for files that the loader cannot hash. */
  hash: string | null
}

/** A head profile that the owner has not approved. */
export type WaitingProfile = {
  repository: string
  commit: string
  state: "valid" | "invalid"
  /** True when the repository has an approved profile: a change. */
  changed: boolean
  /** When the head took this content. */
  since: Date
}

// GitHub names are not case-sensitive.
const keyOf = (repository: string) => repository.toLowerCase()

/**
 * Keeps one read of the head. Returns true when the state or the hash
 * changed, so the sidebar must read again. The wait keeps its age while the
 * content stays.
 */
export async function recordProfileHead(
  db: Db,
  read: ProfileHeadRead,
): Promise<boolean> {
  const repository = keyOf(read.repository)
  const [before] = await run(
    db.orm
      .select({ state: profileHeads.state, hash: profileHeads.hash })
      .from(profileHeads)
      .where(eq(profileHeads.repository, repository)),
  )
  const changed =
    before === undefined ||
    before.state !== read.state ||
    before.hash !== read.hash
  const now = new Date()
  const values = {
    name: read.repository,
    commit: read.commit,
    state: read.state,
    hash: read.hash,
    readAt: now,
    ...(changed ? { changedAt: now } : {}),
  }
  await run(
    db.orm
      .insert(profileHeads)
      .values({ repository, ...values, changedAt: now })
      .onConflictDoUpdate({ target: profileHeads.repository, set: values }),
  )
  return changed
}

/**
 * The head profiles that wait for the owner, newest wait first: profile
 * files whose hash is not the approved hash of the repository, and files
 * that fail a check.
 */
export async function waitingProfiles(db: Db): Promise<WaitingProfile[]> {
  const rows = await run(
    db.orm
      .select({
        name: profileHeads.name,
        commit: profileHeads.commit,
        state: profileHeads.state,
        changedAt: profileHeads.changedAt,
        approved: repositoryProfiles.hash,
      })
      .from(profileHeads)
      .leftJoin(
        repositoryProfiles,
        eq(repositoryProfiles.repository, profileHeads.repository),
      )
      .where(
        and(
          ne(profileHeads.state, "none"),
          or(
            isNull(repositoryProfiles.hash),
            isNull(profileHeads.hash),
            ne(profileHeads.hash, repositoryProfiles.hash),
          ),
        ),
      )
      .orderBy(desc(profileHeads.changedAt)),
  )
  return rows.flatMap((row): WaitingProfile[] =>
    row.state === "valid" || row.state === "invalid"
      ? [
          {
            repository: row.name,
            commit: row.commit,
            state: row.state,
            changed: row.approved !== null,
            since: row.changedAt,
          },
        ]
      : [],
  )
}
