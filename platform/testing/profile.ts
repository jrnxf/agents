// Approves a run profile with the given limits, for a test that needs a run
// with other limits than the platform defaults (run profile spec 3.4).

import { approveProfile } from "../db/profiles"
import { profileHash, type ProfileFiles } from "../profile/load"

import type { Db } from "../db/pool"
import type { WorkspaceLimits } from "../profile/limits"

export async function approveLimits(
  db: Db,
  repository: string,
  limits: Partial<WorkspaceLimits>,
  containerfile: string | null = null,
): Promise<string> {
  const files: ProfileFiles = {
    fileName: "profile.jsonc",
    profile: JSON.stringify({ version: 1, limits }),
    containerfile,
  }
  const hash = profileHash(files)
  await approveProfile(db, { repository, hash, files, approvedBy: "owner" })
  return hash
}
