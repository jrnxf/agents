// The pairing (sign-in spec 5.3): a one-time grant that the owner makes, and
// that a new device or runner redeems for its credential. The code is 12
// characters of Crockford base32 (60 bits). The hub stores its SHA-256
// digest, never the code.

import { randomBytes } from "node:crypto"

import {
  insertPairing,
  redeemPairingRow,
  type AccessClient,
  type AccessKind,
} from "../db/access"
import { makeCredential, secretDigest } from "./credential"

import type { Db } from "../db/pool"

/** A pairing ends this long after it is made. */
export const PAIRING_LIFETIME_MS = 10 * 60 * 1000

/** The failed redeems that the hub takes in one window, for the whole hub. */
export const REDEEM_FAILURE_LIMIT = 10
export const REDEEM_FAILURE_WINDOW_MS = 60 * 1000

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const codeLength = 12

/** Makes a pairing code: 12 random characters of Crockford base32. */
export function makePairingCode(): string {
  // 32 divides 256, so each byte masked to 5 bits picks a character with
  // the same chance.
  return Array.from(
    randomBytes(codeLength),
    (byte) => alphabet[byte & 31],
  ).join("")
}

/** The code in groups of four, as a screen shows it: `K7M2-9QXA-P4TB`. */
export function formatPairingCode(code: string): string {
  return code.match(/.{1,4}/g)?.join("-") ?? code
}

/**
 * Reads a typed code. Ignores case, dashes and spaces, and reads `O` as `0`
 * and `I` and `L` as `1`. Returns the code in the form that `makePairingCode`
 * gives, or null when it is not one.
 */
export function readPairingCode(typed: string): string | null {
  const code = typed
    .toUpperCase()
    .replaceAll(/[\s-]/g, "")
    .replaceAll("O", "0")
    .replaceAll(/[IL]/g, "1")
  if (code.length !== codeLength) return null
  for (const character of code) {
    if (!alphabet.includes(character)) return null
  }
  return code
}

/** Makes a pairing and returns its code. The code is not stored. */
export async function createPairing(
  db: Db,
  options: { kind: AccessKind; createdBy: string | null; now?: Date },
): Promise<{ id: string; code: string; expiresAt: Date }> {
  const now = options.now ?? new Date()
  const code = makePairingCode()
  const expiresAt = new Date(now.getTime() + PAIRING_LIFETIME_MS)
  const { id } = await insertPairing(db, {
    kind: options.kind,
    digest: secretDigest(code),
    createdBy: options.createdBy,
    createdAt: now,
    expiresAt,
  })
  return { id, code, expiresAt }
}

/**
 * Counts the failed redeems of the whole hub in memory. A restart of the
 * service resets it.
 */
export type RedeemLimiter = {
  /**
   * Takes a slot for one redeem before its read, so redeems sent at one time
   * cannot pass the limit together. Returns null when the last window holds
   * the limit. Else returns the release of the slot, for a redeem that works:
   * a slot that is not released counts as a failure.
   */
  take: (now: Date) => (() => void) | null
}

export function createRedeemLimiter(): RedeemLimiter {
  let slots: { at: number }[] = []
  return {
    take: (now) => {
      const start = now.getTime() - REDEEM_FAILURE_WINDOW_MS
      slots = slots.filter((slot) => slot.at > start)
      if (slots.length >= REDEEM_FAILURE_LIMIT) return null
      const slot = { at: now.getTime() }
      slots.push(slot)
      return () => {
        slots = slots.filter((other) => other !== slot)
      }
    },
  }
}

export type RedeemInput = { code: string; now?: Date } & (
  | {
      kind: "device"
      client: Exclude<AccessClient, "runner">
      name: string
    }
  | { kind: "runner"; runner: { id: string; name: string } }
)

export type RedeemResult =
  | { ok: true; credential: { id: string; kind: AccessKind; secret: string } }
  | { ok: false; error: "pairing_invalid" | "pairing_limit" }

/**
 * Redeems a pairing code for a credential. A wrong, used and ended code, and
 * a code of the other kind, all fail with the same `pairing_invalid`. After
 * the limit of failed redeems in the last minute, each redeem fails with
 * `pairing_limit`. A redeem that throws keeps its slot, so it counts as a
 * failure. The secret of the credential is in the answer and nowhere else.
 */
export async function redeemPairing(
  db: Db,
  limiter: RedeemLimiter,
  input: RedeemInput,
): Promise<RedeemResult> {
  const now = input.now ?? new Date()
  const release = limiter.take(now)
  if (!release) return { ok: false, error: "pairing_limit" }
  const code = readPairingCode(input.code)
  if (code === null) return { ok: false, error: "pairing_invalid" }
  const secret = makeCredential(input.kind)
  const made = await redeemPairingRow(db, {
    digest: secretDigest(code),
    kind: input.kind,
    at: now,
    credential: {
      digest: secretDigest(secret),
      ...(input.kind === "device"
        ? { name: input.name, client: input.client, runnerId: null }
        : {
            name: input.runner.name,
            client: "runner",
            runnerId: input.runner.id,
          }),
    },
  })
  if (!made) return { ok: false, error: "pairing_invalid" }
  release()
  return { ok: true, credential: { id: made.id, kind: input.kind, secret } }
}
