// The queries of the access list: the credentials of the paired devices and
// runners, the pairings that make them, and the id of the hub (sign-in spec
// 5.10). Each row holds a digest, never a secret. platform/access/ makes the
// secrets and their digests.

import { and, desc, eq, gt, isNull, lte, or, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { inTransaction, ormOf } from "./runs"
import {
  accessCredentials,
  accessPairings,
  hubIdentity,
  pushSubscriptions,
} from "./schema"

export type AccessKind = "device" | "runner"
export type AccessClient = "browser" | "mac-app" | "phone-app" | "runner"

export type StoredCredential = {
  id: string
  kind: AccessKind
  runnerId: string | null
  createdAt: Date
  lastUsedAt: Date | null
}

/** Reads one credential by its digest, through the unique index. */
export async function findCredentialByDigest(
  db: Db,
  digest: string,
): Promise<StoredCredential | undefined> {
  const [row] = await run(
    db.orm
      .select({
        id: accessCredentials.id,
        kind: accessCredentials.kind,
        runnerId: accessCredentials.runnerId,
        createdAt: accessCredentials.createdAt,
        lastUsedAt: accessCredentials.lastUsedAt,
      })
      .from(accessCredentials)
      .where(eq(accessCredentials.digest, digest)),
  )
  return row
}

/**
 * Writes the last use of a credential, unless another request wrote one at
 * `notAfter` or later. So two services or two requests at one time write it
 * once. A use with no `address` (an open line) keeps the last address.
 */
export async function recordCredentialUse(
  db: Db,
  id: string,
  use: { at: Date; address?: string | null; notAfter: Date },
): Promise<void> {
  await run(
    db.orm
      .update(accessCredentials)
      .set({
        lastUsedAt: use.at,
        ...(use.address === undefined ? {} : { lastAddress: use.address }),
      })
      .where(
        and(
          eq(accessCredentials.id, id),
          or(
            isNull(accessCredentials.lastUsedAt),
            lte(accessCredentials.lastUsedAt, use.notAfter),
          ),
        ),
      ),
  )
}

/** Stores a new pairing. */
export async function insertPairing(
  db: Db,
  pairing: {
    kind: AccessKind
    digest: string
    createdBy: string | null
    createdAt: Date
    expiresAt: Date
  },
): Promise<{ id: string }> {
  const [row] = await run(
    db.orm
      .insert(accessPairings)
      .values(pairing)
      .returning({ id: accessPairings.id }),
  )
  if (!row) throw new Error("The pairing insert returned no row.")
  return row
}

export type NewCredential = {
  digest: string
  name: string
  client: AccessClient
  runnerId: string | null
}

/**
 * Uses an open pairing and makes its credential, in one transaction. The
 * pairing must have this digest and kind, no use yet, and an end after `at`.
 * A credential with a runner id replaces the credential of that runner.
 * Returns null, and changes nothing, when no open pairing matches.
 */
export async function redeemPairingRow(
  db: Db,
  redeem: {
    digest: string
    kind: AccessKind
    at: Date
    credential: NewCredential
  },
): Promise<{ id: string } | null> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    // One update marks the pairing used, so two redeems of one code at one
    // time make one credential.
    const [pairing] = await run(
      tx
        .update(accessPairings)
        .set({ usedAt: redeem.at })
        .where(
          and(
            eq(accessPairings.digest, redeem.digest),
            eq(accessPairings.kind, redeem.kind),
            isNull(accessPairings.usedAt),
            gt(accessPairings.expiresAt, redeem.at),
          ),
        )
        .returning({
          id: accessPairings.id,
          createdBy: accessPairings.createdBy,
        }),
    )
    if (!pairing) return null
    const { runnerId } = redeem.credential
    if (runnerId !== null) {
      // Two redeems for one runner at one time take turns here, so the second
      // deletes the credential of the first and makes one row, not a
      // duplicate key. The lock ends with the transaction.
      await run(
        tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${"access_runner:" + runnerId}, 0))`,
        ),
      )
      await run(
        tx
          .delete(accessCredentials)
          .where(eq(accessCredentials.runnerId, runnerId)),
      )
    }
    const [credential] = await run(
      tx
        .insert(accessCredentials)
        .values({
          kind: redeem.kind,
          ...redeem.credential,
          createdAt: redeem.at,
          createdBy: pairing.createdBy,
        })
        .returning({ id: accessCredentials.id }),
    )
    if (!credential) throw new Error("The credential insert returned no row.")
    await run(
      tx
        .update(accessPairings)
        .set({ usedBy: credential.id })
        .where(eq(accessPairings.id, pairing.id)),
    )
    return credential
  })
}

/**
 * The id of this hub. The first call makes it, and each later call reads the
 * same id, across restarts of the service.
 */
export async function ensureHubId(db: Db): Promise<string> {
  const read = async () =>
    (await run(db.orm.select({ id: hubIdentity.id }).from(hubIdentity)))[0]
  const existing = await read()
  if (existing) return existing.id
  // Two services that start at one time: the unique index keeps one row.
  await run(db.orm.insert(hubIdentity).values({}).onConflictDoNothing())
  const made = await read()
  if (!made) throw new Error("The hub identity insert left no row.")
  return made.id
}

export type AccessListRow = {
  id: string
  kind: AccessKind
  name: string
  client: AccessClient
  runnerId: string | null
  createdAt: Date
  lastUsedAt: Date | null
  lastAddress: string | null
}

/** The access list: each credential, newest first. No digest. */
export async function listCredentials(db: Db): Promise<AccessListRow[]> {
  return run(
    db.orm
      .select({
        id: accessCredentials.id,
        kind: accessCredentials.kind,
        name: accessCredentials.name,
        client: accessCredentials.client,
        runnerId: accessCredentials.runnerId,
        createdAt: accessCredentials.createdAt,
        lastUsedAt: accessCredentials.lastUsedAt,
        lastAddress: accessCredentials.lastAddress,
      })
      .from(accessCredentials)
      .orderBy(desc(accessCredentials.createdAt)),
  )
}

/**
 * Removes a credential and the push subscriptions of its device, in one
 * transaction. Returns the name and kind of the removed credential, or null
 * when no credential has the id.
 */
export async function removeCredential(
  db: Db,
  id: string,
): Promise<{ name: string; kind: AccessKind } | null> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const [removed] = await run(
      tx
        .delete(accessCredentials)
        .where(eq(accessCredentials.id, id))
        .returning({
          name: accessCredentials.name,
          kind: accessCredentials.kind,
        }),
    )
    if (!removed) return null
    await run(
      tx.delete(pushSubscriptions).where(eq(pushSubscriptions.deviceId, id)),
    )
    return removed
  })
}
