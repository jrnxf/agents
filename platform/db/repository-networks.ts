// The network level of each repository (M4 6.15). A row exists only for a
// level that is not `limited`, so a repository with no row is `limited`.
// Only the owner sets a level, through the web app. No tool and no run can.

import { eq, inArray } from "drizzle-orm"

import {
  DEFAULT_NETWORK,
  isNetworkLevel,
  type NetworkLevel,
} from "../sandbox/network"
import { run, type Db } from "./pool"
import { repositoryNetworks } from "./schema"

// GitHub names are not case-sensitive.
const keyOf = (repository: string) => repository.toLowerCase()

/** The level of a repository. */
export async function getRepositoryNetwork(
  db: Db,
  repository: string,
): Promise<NetworkLevel> {
  const [row] = await run(
    db.orm
      .select({ level: repositoryNetworks.level })
      .from(repositoryNetworks)
      .where(eq(repositoryNetworks.repository, keyOf(repository))),
  )
  return isNetworkLevel(row?.level) ? row.level : DEFAULT_NETWORK
}

/** The level of each repository of the list, by its name as given. */
export async function getRepositoryNetworks(
  db: Db,
  repositories: readonly string[],
): Promise<Map<string, NetworkLevel>> {
  const levels = new Map<string, NetworkLevel>(
    repositories.map((name) => [name, DEFAULT_NETWORK]),
  )
  if (repositories.length === 0) return levels
  const rows = await run(
    db.orm
      .select()
      .from(repositoryNetworks)
      .where(
        inArray(repositoryNetworks.repository, [
          ...new Set(repositories.map(keyOf)),
        ]),
      ),
  )
  const stored = new Map(rows.map((row) => [row.repository, row.level]))
  for (const name of repositories) {
    const level = stored.get(keyOf(name))
    if (isNetworkLevel(level)) levels.set(name, level)
  }
  return levels
}

/** Sets the level of a repository for every later start of a sandbox. */
export async function setRepositoryNetwork(
  db: Db,
  repository: string,
  level: NetworkLevel,
): Promise<void> {
  const key = keyOf(repository)
  if (level === DEFAULT_NETWORK) {
    await run(
      db.orm
        .delete(repositoryNetworks)
        .where(eq(repositoryNetworks.repository, key)),
    )
    return
  }
  const updatedAt = new Date()
  await run(
    db.orm
      .insert(repositoryNetworks)
      .values({ repository: key, level, updatedAt })
      .onConflictDoUpdate({
        target: repositoryNetworks.repository,
        set: { level, updatedAt },
      }),
  )
}
