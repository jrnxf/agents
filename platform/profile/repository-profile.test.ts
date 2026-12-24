// The bug: an edit of the run profile of this repository breaks a rule of
// the loader, so the approval page refuses it, and each run on jrnxf/agents
// falls back to the platform defaults, no Postgres and no check.

import { expect, test } from "bun:test"
import { join } from "node:path"

import { readProfile } from "./load"
import { profileLimits } from "./schema"

const root = join(import.meta.dir, "..", "..")

test("the run profile of this repository loads as valid, with 4096 MB, Postgres 17 and the steps of bun preflight", async () => {
  const read = await readProfile(
    (paths) =>
      Promise.all(
        paths.map(async (path) => {
          const file = Bun.file(join(root, path))
          return (await file.exists())
            ? new Uint8Array(await file.arrayBuffer())
            : null
        }),
      ),
    async (paths) => paths.map(() => false),
  )
  if (read.kind !== "valid") throw new Error(JSON.stringify(read))
  expect(read.files.fileName).toBe("profile.jsonc")
  expect(profileLimits(read.profile).memoryMb).toBe(4096)
  expect(read.files.containerfile).toContain("postgresql-17=")
  expect(read.profile.check?.map((step) => step.name)).toEqual([
    "lint",
    "format",
    "typecheck",
    "tests",
    "registry",
    "pack",
  ])
})
