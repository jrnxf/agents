// The credential of a paired device or runner (sign-in spec 5.2): an opaque
// random secret, stored on the hub as its SHA-256 digest. This module makes a
// credential and checks one. It never logs or stores the secret.

import { createHash, randomBytes } from "node:crypto"

import {
  findCredentialByDigest,
  recordCredentialUse,
  type AccessKind,
} from "../db/access"

import type { Db } from "../db/pool"

/** A credential with no use for this long stops working. */
export const CREDENTIAL_IDLE_LIMIT_MS = 30 * 24 * 60 * 60 * 1000

/** The hub writes the last use of one credential at most this often. */
export const LAST_USE_WRITE_INTERVAL_MS = 60 * 1000

const prefixes = { device: "agd_", runner: "agr_" } as const satisfies Record<
  AccessKind,
  string
>

// 32 bytes are 43 characters of base64url with no padding.
const credentialPattern = /^ag[dr]_[A-Za-z0-9_-]{43}$/

/** Makes a credential: the prefix of its kind, then 32 random bytes. */
export function makeCredential(kind: AccessKind): string {
  return prefixes[kind] + randomBytes(32).toString("base64url")
}

/** The SHA-256 digest of a secret, in lowercase hex. The hub stores this. */
export function secretDigest(secret: string): string {
  return createHash("sha256").update(secret).digest("hex")
}

export type CheckedCredential = {
  id: string
  kind: AccessKind
  runnerId: string | null
}

/**
 * Checks a credential with one read by its digest. Returns its id, kind and
 * runner id, or null for an unknown, malformed or expired one. Writes the
 * last use when the stored one is older than a minute.
 */
export async function checkCredential(
  db: Db,
  secret: string,
  options: { address?: string | null; now?: Date } = {},
): Promise<CheckedCredential | null> {
  // A value of the wrong form costs no read.
  if (!credentialPattern.test(secret)) return null
  const now = options.now ?? new Date()
  const row = await findCredentialByDigest(db, secretDigest(secret))
  if (!row) return null
  const lastUse = row.lastUsedAt ?? row.createdAt
  if (now.getTime() - lastUse.getTime() >= CREDENTIAL_IDLE_LIMIT_MS) {
    return null
  }
  const notAfter = new Date(now.getTime() - LAST_USE_WRITE_INTERVAL_MS)
  if (row.lastUsedAt === null || row.lastUsedAt <= notAfter) {
    await recordCredentialUse(db, row.id, {
      at: now,
      address: options.address ?? null,
      notAfter,
    })
  }
  return { id: row.id, kind: row.kind, runnerId: row.runnerId }
}
