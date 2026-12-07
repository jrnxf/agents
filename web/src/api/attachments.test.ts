import { describe, expect, test } from "bun:test"

import { shrinkTarget } from "./attachments"

const MiB = 1024 * 1024

// The bug: a phone photo goes up at full size and the service refuses it, or
// a large GIF is drawn again and loses its animation (spec 5.5).
describe("shrinkTarget", () => {
  test.each([
    ["a phone photo", "image/jpeg", 3 * MiB, 4032, 3024, [2576, 1932]],
    ["a tall screenshot", "image/png", 1 * MiB, 1170, 2600, [1159, 2576]],
    ["an image at the edge", "image/png", 5 * MiB, 2576, 1000, null],
    [
      "a small image over 5 MiB",
      "image/webp",
      6 * MiB,
      2000,
      1500,
      [2000, 1500],
    ],
    ["a large GIF", "image/gif", 9 * MiB, 4000, 3000, null],
    ["a file", "application/pdf", 9 * MiB, 0, 0, null],
  ] as const)("%s", (_, type, bytes, width, height, expected) => {
    const target = shrinkTarget(type, bytes, width, height)
    expect(target === null ? null : [target.width, target.height]).toEqual(
      expected === null ? null : [...expected],
    )
  })
})
