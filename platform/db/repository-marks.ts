// The mark of each repository in the sidebar (needs-you sidebar, issue 06).
// The source, in order: an upload of the owner, an icon file that the lookup
// read from the repository, else no row and the browser draws two letters.
// A lookup never replaces an upload: the write of a lookup skips an upload
// row in the same statement.

import { and, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm"
import { union } from "drizzle-orm/pg-core"
import { createHash } from "node:crypto"

import { run, type Db } from "./pool"
import { repositoryMarks, runs, workspaces } from "./schema"

export type MarkSource = "upload" | "repo"

/** What the list says of one repository: no bytes. */
export type MarkSummary = {
  repository: string
  source: MarkSource | null
  /** The file of the repository that the lookup found. */
  path: string | null
  /** A hash of the bytes. Null when the repository has no image. */
  version: string | null
}

export type MarkImage = {
  mediaType: string
  bytes: Uint8Array
  version: string
}

// GitHub names are not case-sensitive.
const keyOf = (repository: string) => repository.toLowerCase()

/** A hash of the bytes of a mark, for its image URL. */
export const markVersion = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex").slice(0, 16)

/**
 * Each repository that a thread names, once by its lowercase key: of a
 * workspace, the repository that a run asked for, the subject of a webhook
 * run, or the repository of a handoff. It keeps one spelling of each name.
 */
function namedRepositories(db: Db) {
  const named = union(
    db.orm
      .select({ name: sql<string>`${workspaces.repository}`.as("name") })
      .from(workspaces)
      .where(isNotNull(workspaces.repository)),
    db.orm
      .select({ name: sql<string>`${runs.repository}`.as("name") })
      .from(runs)
      .where(isNotNull(runs.repository)),
    db.orm
      .select({ name: sql<string>`${runs.subjectRepository}`.as("name") })
      .from(runs)
      .where(isNotNull(runs.subjectRepository)),
    db.orm
      .select({ name: sql<string>`${runs.handoffRepository}`.as("name") })
      .from(runs)
      .where(isNotNull(runs.handoffRepository)),
  ).as("named")
  // oxlint-disable-next-line agents/drizzle-run -- a subquery: the reads below run it
  return db.orm
    .select({
      key: sql<string>`lower(${named.name})`.as("key"),
      name: sql<string>`max(${named.name})`.as("name"),
    })
    .from(named)
    .groupBy(sql`1`)
    .as("repository_names")
}

/**
 * Each repository that a thread names, and each one with a mark, by name:
 * the list of the sidebar and of Settings. It reads no bytes.
 */
export async function listRepositoryMarks(db: Db): Promise<MarkSummary[]> {
  const names = namedRepositories(db)
  const rows = await run(
    db.orm
      .select({
        name: names.name,
        repository: repositoryMarks.repository,
        source: repositoryMarks.source,
        path: repositoryMarks.path,
        version: repositoryMarks.version,
      })
      .from(names)
      .fullJoin(repositoryMarks, eq(repositoryMarks.repository, names.key)),
  )
  return rows
    .map((row): MarkSummary => ({
      repository: row.name ?? row.repository ?? "",
      source: isMarkSource(row.source) ? row.source : null,
      path: row.version === null ? null : row.path,
      version: row.version,
    }))
    .filter((mark) => mark.repository !== "")
    .toSorted((a, b) => keyOf(a.repository).localeCompare(keyOf(b.repository)))
}

/** The image of a repository, or null when it has none. */
export async function getRepositoryMark(
  db: Db,
  repository: string,
): Promise<MarkImage | null> {
  const [row] = await run(
    db.orm
      .select({
        mediaType: repositoryMarks.mediaType,
        bytes: repositoryMarks.bytes,
        version: repositoryMarks.version,
      })
      .from(repositoryMarks)
      .where(eq(repositoryMarks.repository, keyOf(repository))),
  )
  if (
    row === undefined ||
    row.mediaType === null ||
    row.bytes === null ||
    row.version === null
  ) {
    return null
  }
  return { mediaType: row.mediaType, bytes: row.bytes, version: row.version }
}

/** Stores an upload of the owner. It replaces any mark of the repository. */
export async function setUploadedMark(
  db: Db,
  repository: string,
  image: { mediaType: string; bytes: Uint8Array },
): Promise<void> {
  const values = {
    source: "upload",
    mediaType: image.mediaType,
    bytes: image.bytes,
    path: null,
    version: markVersion(image.bytes),
    checkedAt: new Date(),
  }
  await run(
    db.orm
      .insert(repositoryMarks)
      .values({ repository: keyOf(repository), ...values })
      .onConflictDoUpdate({ target: repositoryMarks.repository, set: values }),
  )
}

/**
 * Removes the upload of a repository. True when one was there. A file of
 * the repository shows again after the next lookup.
 */
export async function deleteUploadedMark(
  db: Db,
  repository: string,
): Promise<boolean> {
  const removed = await run(
    db.orm
      .delete(repositoryMarks)
      .where(
        and(
          eq(repositoryMarks.repository, keyOf(repository)),
          eq(repositoryMarks.source, "upload"),
        ),
      )
      .returning({ repository: repositoryMarks.repository }),
  )
  return removed.length > 0
}

/**
 * Stores what a lookup found: a file of the repository, or null for none.
 * It skips a repository with an upload, in the same statement, so a lookup
 * that ends after an upload does not replace it. True when it wrote.
 */
export async function storeLookedUpMark(
  db: Db,
  repository: string,
  found: { path: string; mediaType: string; bytes: Uint8Array } | null,
  now: Date,
): Promise<boolean> {
  const values = {
    source: "repo",
    mediaType: found?.mediaType ?? null,
    bytes: found?.bytes ?? null,
    path: found?.path ?? null,
    version: found === null ? null : markVersion(found.bytes),
    checkedAt: now,
  }
  const written = await run(
    db.orm
      .insert(repositoryMarks)
      .values({ repository: keyOf(repository), ...values })
      .onConflictDoUpdate({
        target: repositoryMarks.repository,
        set: values,
        setWhere: eq(repositoryMarks.source, "repo"),
      })
      .returning({ repository: repositoryMarks.repository }),
  )
  return written.length > 0
}

/**
 * The repositories that a lookup must read: each one that a thread names
 * with no mark yet, and each file of a repository checked before `before`.
 * Never one with an upload.
 */
export async function repositoriesToCheck(
  db: Db,
  before: Date,
  limit: number,
): Promise<string[]> {
  const names = namedRepositories(db)
  const rows = await run(
    db.orm
      .select({ name: names.name })
      .from(names)
      .leftJoin(repositoryMarks, eq(repositoryMarks.repository, names.key))
      .where(
        or(
          isNull(repositoryMarks.repository),
          and(
            eq(repositoryMarks.source, "repo"),
            lt(repositoryMarks.checkedAt, before),
          ),
        ),
      )
      .orderBy(names.key)
      .limit(limit),
  )
  return rows.map((row) => row.name)
}

function isMarkSource(value: string | null): value is MarkSource {
  return value === "upload" || value === "repo"
}
