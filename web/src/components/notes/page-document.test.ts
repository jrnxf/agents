import { expect, test } from "bun:test"

import { pageDocument } from "./page-document"

const nonceOf = (document: { srcdoc: string }): string | undefined =>
  /'nonce-([^']+)'/.exec(document.srcdoc)?.[1]

// The bug: the nonce is fixed, so an agent page writes that nonce into a
// `<script nonce>` of its own, and its script runs in the page frame.
test("two page frames share one nonce", () => {
  const layer = "https://example.com/page-layer.js"
  const first = nonceOf(pageDocument("<p>page</p>", layer))
  const second = nonceOf(pageDocument("<p>page</p>", layer))
  expect(first).toBeString()
  expect(second).toBeString()
  expect(first).not.toBe(second)
})
