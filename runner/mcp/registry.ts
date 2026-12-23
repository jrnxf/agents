// The thread tokens (tools for threads spec, section 5.3). A token is 43
// characters: a `~` at each fifth one, and 34 random base64url characters,
// 204 bits. The registry keeps only its SHA-256 hash and the thread, in
// memory: no file and no table holds a token. T3 Code keeps its tokens the
// same way (spec section 2.4).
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
  /** Remove live tokens from text without retaining their plaintext. */
  redact(text: string): string
  /** Stops the token of the thread. */
  revoke(thread: string): void
  /** Stops each token. */
  revokeAll(): void
}

// The layout of a token. Index 2, 7, 12, ..., 42 holds `~`, so each run of
// 6 characters of a token holds a `~`, and a plain word, id or number never
// matches a window of it (`token-scan.ts`). Each other index holds one of
// the 64 base64url characters, from a byte masked to 6 bits, with no bias.
const tokenLength = 43
const fixed = "~"
const alphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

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
      const bytes = crypto.getRandomValues(new Uint8Array(tokenLength))
      const token = Array.from(bytes, (byte, index) =>
        index % 5 === 2 ? fixed : alphabet.charAt(byte & 63),
      ).join("")
      const hash = hashOf(token)
      threads.set(hash, thread)
      hashes.set(thread, hash)
      return token
    },
    resolve(token) {
      if (token === "") return null
      return threads.get(hashOf(token)) ?? null
    },
    redact(text) {
      // A token can be inside a longer word. Test overlapping candidates
      // against the same hashes as resolve(). The last character of a
      // token is always `~`.
      return text.replaceAll(/[A-Za-z0-9_~-]{43,}/g, (word) => {
        let start = 0
        let clean = ""
        for (let end = 43; end <= word.length; end++) {
          if (word.charAt(end - 1) !== fixed) continue
          if (!threads.has(hashOf(word.slice(end - 43, end)))) continue
          clean += word.slice(start, end - 43) + "[redacted]"
          start = end
          end += 42
        }
        return clean + word.slice(start)
      })
    },
    revoke,
    revokeAll() {
      threads.clear()
      hashes.clear()
    },
  }
}
