// The reads of the approved run profiles that the limits of the runs need
// (docs/specs/run-profile/spec.md 3.4). profiles.ts writes the approvals.

import { and, eq } from "drizzle-orm"

import { run, type Db } from "./pool"
import { profiles, repositoryProfiles } from "./schema"

import type { ProfileFiles } from "../profile/load"

/** The current approved profile files of every repository that has one. */
export async function currentProfileFiles(
  db: Db,
): Promise<(ProfileFiles & { repository: string; hash: string })[]> {
  const rows = await run(
    db.orm
      .select({
        repository: profiles.repository,
        hash: profiles.hash,
        fileName: profiles.fileName,
        profile: profiles.profile,
        containerfile: profiles.containerfile,
      })
      .from(repositoryProfiles)
      .innerJoin(
        profiles,
        and(
          eq(profiles.repository, repositoryProfiles.repository),
          eq(profiles.hash, repositoryProfiles.hash),
        ),
      ),
  )
  return rows.flatMap((row) =>
    row.fileName === "profile.jsonc" || row.fileName === "profile.json"
      ? [{ ...row, fileName: row.fileName }]
      : [],
  )
}
