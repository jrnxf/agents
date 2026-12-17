// The reads of the profile images (platform/profile/image.ts): which approved
// profiles need an image now.

import { and, eq, isNotNull, ne } from "drizzle-orm"

import { run, type Db } from "./pool"
import { profiles, repositoryProfiles, workspaces } from "./schema"

import type { ProfileImageSource } from "../profile/image"

/**
 * The current approved profile of each repository, with its image file, for
 * `agents sandbox ensure --profiles`.
 */
export async function listCurrentProfiles(
  db: Db,
): Promise<ProfileImageSource[]> {
  return run(
    db.orm
      .select({
        repository: profiles.repository,
        hash: profiles.hash,
        containerfile: profiles.containerfile,
      })
      .from(repositoryProfiles)
      .innerJoin(
        profiles,
        and(
          eq(profiles.repository, repositoryProfiles.repository),
          eq(profiles.hash, repositoryProfiles.hash),
        ),
      )
      .orderBy(profiles.repository),
  )
}

/**
 * The profile hashes that runs use or will use: the current approved profile
 * of each repository, and the profile of each workspace that is not removed.
 * A live or kept workspace keeps its profile on a resume, even after a newer
 * approval (run profile spec 3.3), so the sweep must keep its image too.
 */
export async function listProfileHashesInUse(db: Db): Promise<string[]> {
  const rows = await run(
    db.orm
      .select({ hash: workspaces.profileHash })
      .from(workspaces)
      .where(
        and(isNotNull(workspaces.profileHash), ne(workspaces.state, "removed")),
      )
      .union(
        db.orm
          .select({ hash: repositoryProfiles.hash })
          .from(repositoryProfiles),
      ),
  )
  return rows.flatMap((row) => (row.hash === null ? [] : [row.hash]))
}
