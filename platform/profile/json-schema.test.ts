// The bug: a change of the zod schema of the profile leaves the published
// JSON Schema behind, so the editor of a repository marks a valid profile as
// wrong, or misses a key that the service refuses.

import { expect, test } from "bun:test"
import { join } from "node:path"

import { PROFILE_SCHEMA_FILE, profileJsonSchema } from "./schema"

test("the JSON Schema file matches the zod schema of the profile", async () => {
  const file = join(import.meta.dir, "..", "..", PROFILE_SCHEMA_FILE)
  const written: unknown = await Bun.file(file).json()
  expect(
    written,
    `${PROFILE_SCHEMA_FILE} drifted from platform/profile/schema.ts: run bun run schema:profile`,
  ).toEqual(profileJsonSchema())
})
