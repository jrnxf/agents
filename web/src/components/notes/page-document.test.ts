import { expect, test } from "bun:test"

import { pageDocument } from "./page-document"

const nonceOf = (document: string): string | undefined =>
  /'nonce-([^']+)'/.exec(document)?.[1]

// The bug: two page frames share one nonce, so one page knows the nonce of
// another and can run a script there.
test("two page frames share one nonce", () => {
  const layer = "https://example.com/page-layer.js"
  const first = nonceOf(pageDocument("<p>page</p>", layer))
  const second = nonceOf(pageDocument("<p>page</p>", layer))
  expect(first).toBeString()
  expect(second).toBeString()
  expect(first).not.toBe(second)
})
