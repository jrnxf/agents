import { describe, expect, test } from "bun:test"

import { removalWarning } from "@/api/access"

import type { DeviceRow } from "@jrnxf/tiller/chat/protocol"

function row(id: string, more: Partial<DeviceRow> = {}): DeviceRow {
  return {
    id,
    name: `Device ${id}`,
    client: "browser",
    createdAt: 0,
    lastUsedAt: null,
    lastAddress: null,
    expired: false,
    current: false,
    ...more,
  }
}

// The risk: the owner removes this device while the only other one is
// expired, gets no warning, and can then pair again only from the host.
describe("removalWarning", () => {
  test("an expired device does not count as a way back in", () => {
    const current = row("a", { current: true })
    const rows = [current, row("b", { expired: true })]
    expect(removalWarning(current, rows)).toBe("last")
    expect(removalWarning(current, [...rows, row("c")])).toBe("current")
    expect(removalWarning(rows[1] ?? current, rows)).toBe("other")
  })
})
