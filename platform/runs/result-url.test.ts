import { expect, test } from "bun:test"

import { safeResultUrl } from "./result-url"

// The bug: the model gives a result link that runs a script, or that shows
// one host and opens another, and the run view makes a link of it.
test("only a plain https URL becomes the link of a result", () => {
  const cases: [unknown, string | null][] = [
    [
      "https://github.com/owner/name/pull/18",
      "https://github.com/owner/name/pull/18",
    ],
    ["  https://example.com/a b  ", "https://example.com/a%20b"],
    ["javascript:alert(1)", null],
    ["JAVASCRIPT:alert(1)", null],
    ["data:text/html,<script>alert(1)</script>", null],
    ["http://example.com/", null],
    ["https://github.com@example.com/", null],
    ["//example.com/", null],
    ["/pull/18", null],
    ["", null],
    [18, null],
    [null, null],
    [`https://example.com/${"a".repeat(2100)}`, null],
  ]
  for (const [value, expected] of cases) {
    expect(safeResultUrl(value)).toBe(expected)
  }
})
