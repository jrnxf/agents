// The reads of the profile images (platform/profile/image.ts): which approved
// profiles need an image now.

import { and, eq } from "drizzle-orm"

import { run, type Db } from "./pool"
import { profiles, repositoryProfiles } from "./schema"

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

/** The hash of the current approved profile of each repository. */
export async function listCurrentProfileHashes(db: Db): Promise<string[]> {
  const rows = await run(
    db.orm.select({ hash: repositoryProfiles.hash }).from(repositoryProfiles),
  )
  return rows.map((row) => row.hash)
}
