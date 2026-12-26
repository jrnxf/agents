import { expect, test } from "bun:test"

import { splitPairLink } from "./hub-view"

// The bug: a pasted link puts the code in the URL field, and the app then
// sends the code in a URL that a server sees (`GET /v1/info`), against rule
// 1 of the sign-in spec.
test("a pasted link fills only the code field", () => {
  expect(
    splitPairLink("  https://hub.example.com/pair#K7M2-9QXA-P4TB\n"),
  ).toEqual({ url: "https://hub.example.com", code: "K7M2-9QXA-P4TB" })
  // A typed code or a bare URL is no link: the field keeps what was typed.
  expect(splitPairLink("K7M2-9QXA-P4TB")).toBeNull()
  expect(splitPairLink("https://hub.example.com")).toBeNull()
})
