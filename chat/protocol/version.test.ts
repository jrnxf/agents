import { expect, test } from "bun:test"

import { helloVersions, lineHelloSchema } from "./line"
import { pickVersion, readRequestVersion, type VersionRange } from "./version"

// Bug: a source takes a request from an app of another protocol version, so
// the app misreads the stream with no word to the owner (spec 5.10).
test("a source takes a request of a version that it does not speak", () => {
  const range = { min: 2, max: 3 }
  const of = (value: string | null) => readRequestVersion(value, range)

  expect(readRequestVersion(new Headers(), { min: 1, max: 1 })).toEqual({
    ok: true,
    version: 1,
  })
  expect(
    readRequestVersion(new Headers({ "protocol-version": "3" }), range),
  ).toEqual({ ok: true, version: 3 })

  expect(of(null)).toMatchObject({ ok: false, update: "app" })
  expect(of("1")).toMatchObject({ ok: false, update: "app" })
  expect(of("1")).toHaveProperty(
    "message",
    expect.stringContaining("update the app"),
  )
  expect(of("4")).toMatchObject({ ok: false, update: "server" })
  expect(of("4")).toHaveProperty(
    "message",
    expect.stringContaining("update the server"),
  )
  for (const garbage of ["", "two", "2.0", "02", "-2", "0"]) {
    expect(of(garbage)).toMatchObject({ ok: false, update: "header" })
  }
})

// Bug: a runner and a hub of different ages pick a version that one side
// does not speak, or none when both speak one, so the line closes with
// "Update the runner" for no reason or the copy misreads frames (hub copy
// spec 5.4).
test("a runner that speaks only 3 gets a version from a hub that speaks 1 and 2", () => {
  const hub = { min: 1, max: 2 }
  const hello = (fields: { version: number; versions?: VersionRange }) =>
    lineHelloSchema.parse({
      type: "hello",
      runner: "mac-1",
      name: "Mac",
      ...fields,
    })

  expect(pickVersion(helloVersions(hello({ version: 1 })), hub)).toBe(1)
  expect(pickVersion(helloVersions(hello({ version: 3 })), hub)).toBeNull()
  expect(
    pickVersion(
      helloVersions(hello({ version: 3, versions: { min: 3, max: 4 } })),
      hub,
    ),
  ).toBeNull()
  expect(
    pickVersion(
      helloVersions(hello({ version: 3, versions: { min: 1, max: 3 } })),
      hub,
    ),
  ).toBe(2)
})
