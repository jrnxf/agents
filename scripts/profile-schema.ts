// Writes the JSON Schema of the run profile from its zod schema, for the
// editor (docs/specs/run-profile/spec.md 3.1). A test fails when the file in
// the repository differs from the zod schema: run this script after a change
// of platform/profile/schema.ts. It formats the file with oxfmt after the
// write, so the format check passes too.
import { join } from "node:path"

import {
  PROFILE_SCHEMA_FILE,
  profileJsonSchema,
} from "../platform/profile/schema"

const root = join(import.meta.dir, "..")
const file = join(root, PROFILE_SCHEMA_FILE)
await Bun.write(file, `${JSON.stringify(profileJsonSchema(), null, 2)}\n`)
await Bun.$`${join(root, "node_modules", ".bin", "oxfmt")} --write ${file}`
  .cwd(root)
  .quiet()
console.log(`wrote ${PROFILE_SCHEMA_FILE}`)
