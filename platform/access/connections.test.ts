// The bug: a request passes the credential check just before a removal, and
// its stream joins the map just after the close. The stream of a removed
// device then stays open (sign-in spec 5.10).
import { expect, test } from "bun:test"

import { createConnections } from "./connections"

test("a stream that joins just after its removal stays open", () => {
  const map = createConnections()
  map.close("removed-device")
  let closed = 0
  map.join("removed-device", () => {
    closed += 1
  })
  expect(closed).toBe(1)
  expect(map.isOpen("removed-device")).toBe(false)
})
