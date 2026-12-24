// The run profile that the service last read at the head of the default
// branch of each repository (docs/specs/run-profile/spec.md 3.2, migration
// 0080). A head profile that differs from the approved one waits for the
// owner, and the sidebar lists it under Needs you.

import { and, desc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm"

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
  /**
   * When the read started. A read that started before the kept one is
   * older, and is dropped: two reads can end in the other order.
   */
  readAt: Date
}

/**
 * A head profile that the owner has not approved. `removed`: the head has
 * no profile file, and runs still use the approved profile.
 */
export type WaitingProfile = {
  repository: string
  state: "valid" | "invalid" | "removed"
  /** True when the repository has an approved profile: a change. */
  changed: boolean
  /** When the head took this content. */
  since: Date
}

// GitHub names are not case-sensitive.
const keyOf = (repository: string) => repository.toLowerCase()

/**
 * Keeps one read of the head, unless the kept read started later. Returns
 * true when the state or the hash changed, so the sidebar must read again.
 * The wait keeps its age while the content stays.
 */
export async function recordProfileHead(
  db: Db,
  read: ProfileHeadRead,
): Promise<boolean> {
  const repository = keyOf(read.repository)
  const [before] = await run(
    db.orm
      .select({
        state: profileHeads.state,
        hash: profileHeads.hash,
        readAt: profileHeads.readAt,
      })
      .from(profileHeads)
      .where(eq(profileHeads.repository, repository)),
  )
  if (before !== undefined && before.readAt > read.readAt) return false
  const changed =
    before === undefined ||
    before.state !== read.state ||
    before.hash !== read.hash
  const values = {
    name: read.repository,
    commit: read.commit,
    state: read.state,
    hash: read.hash,
    readAt: read.readAt,
    ...(changed ? { changedAt: read.readAt } : {}),
  }
  const written = await run(
    db.orm
      .insert(profileHeads)
      .values({ repository, ...values, changedAt: read.readAt })
      .onConflictDoUpdate({
        target: profileHeads.repository,
        set: values,
        // A newer read that landed between the select and this write wins.
        setWhere: sql`${profileHeads.readAt} <= excluded.read_at`,
      })
      .returning({ repository: profileHeads.repository }),
  )
  return changed && written.length > 0
}

/**
 * Removes the kept read of a repository that the service can no longer
 * read (the GitHub App lost it), so it leaves Needs you. Returns true when
 * a row went.
 */
export async function forgetProfileHead(
  db: Db,
  repository: string,
): Promise<boolean> {
  const gone = await run(
    db.orm
      .delete(profileHeads)
      .where(eq(profileHeads.repository, keyOf(repository)))
      .returning({ repository: profileHeads.repository }),
  )
  return gone.length > 0
}

/**
 * The name of each repository with a kept read, as the service read it, by
 * its lowercase key.
 */
export async function profileHeadNames(db: Db): Promise<Map<string, string>> {
  const rows = await run(
    db.orm
      .select({ repository: profileHeads.repository, name: profileHeads.name })
      .from(profileHeads),
  )
  return new Map(rows.map((row) => [row.repository, row.name]))
}

/**
 * The head profiles that wait for the owner, newest wait first: profile
 * files whose hash is not the approved hash of the repository, files that
 * fail a check, the pool check too, and a head with no profile file in a
 * repository with an approved profile. An approved profile that the pool
 * refuses only since the last read is not here: the caller checks those.
 */
export async function waitingProfiles(db: Db): Promise<WaitingProfile[]> {
  const rows = await run(
    db.orm
      .select({
        name: profileHeads.name,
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
        or(
          and(
            eq(profileHeads.state, "none"),
            isNotNull(repositoryProfiles.hash),
          ),
          and(
            ne(profileHeads.state, "none"),
            or(
              eq(profileHeads.state, "invalid"),
              isNull(repositoryProfiles.hash),
              isNull(profileHeads.hash),
              ne(profileHeads.hash, repositoryProfiles.hash),
            ),
          ),
        ),
      )
      .orderBy(desc(profileHeads.changedAt)),
  )
  return rows.flatMap((row): WaitingProfile[] => {
    const state =
      row.state === "valid" || row.state === "invalid"
        ? row.state
        : row.state === "none"
          ? "removed"
          : null
    if (state === null) return []
    return [
      {
        repository: row.name,
        state,
        changed: row.approved !== null,
        since: row.changedAt,
      },
    ]
  })
}
