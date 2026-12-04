import { expect, test } from "bun:test"

import { remember } from "./remember"

// The bug: a failed read was not kept, so with a hung Podman each poll of a
// screen started a new Podman command and waited for its full time limit.
test("keeps a failed read for its shorter time, then reads again", async () => {
  let time = 0
  let reads = 0
  const read = remember(
    async () => {
      reads += 1
      throw new Error("Podman did not answer")
    },
    60_000,
    { failMs: 10_000, now: () => time }
  )
  await expect(read("")).rejects.toThrow()
  time = 9_000
  await expect(read("")).rejects.toThrow()
  expect(reads).toBe(1)
  time = 10_000
  await expect(read("")).rejects.toThrow()
  expect(reads).toBe(2)
})
