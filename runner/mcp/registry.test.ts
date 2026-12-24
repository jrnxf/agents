import { expect, test } from "bun:test"

import { makeTokenRegistry } from "./registry"

// Bug: a token with no fixed character can hold a plain word ("output",
// "script") as a run of 6, so the redact sink marks that word in a stored
// key or a command description, and the field breaks. Each run of 6 of a
// token must hold a `~`. The token goes in a bearer header, so each
// character must be one that RFC 6750 allows in a b64token (the server
// tests send minted tokens through the real header). And the registry must
// still find a minted token, also inside a longer word.
test("a minted token holds a ~ in each run of 6, and the registry finds it", () => {
  const registry = makeTokenRegistry()
  const slots = [2, 7, 12, 17, 22, 27, 32, 37, 42]
  const wrong: string[] = []
  for (let i = 0; i < 10_000; i++) {
    const token = registry.issue("thread-a")
    const windows = Array.from({ length: token.length - 5 }, (_, at) =>
      token.slice(at, at + 6),
    )
    const ok =
      token.length === 43 &&
      slots.every((at) => token.charAt(at) === "~") &&
      windows.every((window) => window.includes("~")) &&
      /^[A-Za-z0-9._~+/-]+$/.test(token) &&
      registry.resolve(token) === "thread-a" &&
      registry.redact(`ab${token}cd ~/${token}~ HEAD~3`) ===
        "ab[redacted]cd ~/[redacted]~ HEAD~3"
    if (!ok) wrong.push(token)
  }
  expect(wrong).toEqual([])
})
