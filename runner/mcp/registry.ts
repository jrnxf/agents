// The thread tokens (tools for threads spec, section 5.3). A token is 32
// random bytes in base64url. The registry keeps only its SHA-256 hash and
// the thread, in memory: no file and no table holds a token. T3 Code keeps
// its tokens the same way (spec section 2.4).
//
// `issue` gives the token one time and replaces the older token of that
// thread. The driver factory of the thread keeps the
// token and gives it to each query, so each turn of one driver gets the same
// token. A new driver of the thread (a new host after a failed step, or a
// new runner process) gets a new one, and the old one stops.
//
// The registry does not know turns. The tool server answers a token only
// while its thread has a turn that runs (the live-turn gate).

import { createHash } from "node:crypto"

export type TokenRegistry = {
  /** A new token for the thread. An older token of the thread stops. */
  issue(thread: string): string
  /** The thread of a token, or null for a token that the registry does not know. */
  resolve(token: string): string | null
  /** Stops the token of the thread. */
  revoke(thread: string): void
  /** Stops each token. */
  revokeAll(): void
}

const tokenBytes = 32

function hashOf(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

export function makeTokenRegistry(): TokenRegistry {
  /** The thread of each token hash. */
  const threads = new Map<string, string>()
  /** The token hash of each thread. */
  const hashes = new Map<string, string>()

  function revoke(thread: string) {
    const hash = hashes.get(thread)
    if (hash === undefined) return
    hashes.delete(thread)
    threads.delete(hash)
  }

  return {
    issue(thread) {
      revoke(thread)
      const bytes = crypto.getRandomValues(new Uint8Array(tokenBytes))
      const token = Buffer.from(bytes).toString("base64url")
      const hash = hashOf(token)
      threads.set(hash, thread)
      hashes.set(thread, hash)
      return token
    },
    resolve(token) {
      if (token === "") return null
      return threads.get(hashOf(token)) ?? null
    },
    revoke,
    revokeAll() {
      threads.clear()
      hashes.clear()
    },
  }
}
