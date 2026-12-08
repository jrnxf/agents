import { expect, test } from "bun:test"

import { formatDuration } from "./duration"

// Bug: the runs feed showed a run of 5 seconds as "0m 05s", and a late
// scheduled run as "1h 05m". The short form has no zero pad and no zero part.
test("formatDuration writes the two largest units, with no zero pad", () => {
  expect(
    [0, 5, 60, 90, 1080, 3900, 7200, 86_400 + 3 * 3600 + 59].map(
      formatDuration,
    ),
  ).toEqual(["0s", "5s", "1m", "1m 30s", "18m", "1h 5m", "2h", "1d 3h"])
})
