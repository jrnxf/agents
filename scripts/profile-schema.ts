// Writes the JSON Schema of the run profile from its zod schema, for the
// editor (docs/specs/run-profile/spec.md 3.1). A test fails when the file in
// the repository differs from the zod schema: run this script after a change
// of platform/profile/schema.ts.
import {
  PROFILE_SCHEMA_FILE,
  profileJsonSchema,
} from "../platform/profile/schema"

await Bun.write(
  PROFILE_SCHEMA_FILE,
  `${JSON.stringify(profileJsonSchema(), null, 2)}\n`,
)
console.log(`wrote ${PROFILE_SCHEMA_FILE}`)
