// The command ids that the runner makes for an act of a tool or of the
// runner itself (tools for threads spec, rule 8): a version 5 UUID of a text
// that names the cause, under one fixed namespace. A second send of the same
// cause, also after a restart, gets the first receipt (protocol rule 6). A
// command id is a UUID on the wire (`z.uuid()`), so the text itself cannot be
// the id (build plan, gap 13).

/** The namespace of each cause id of this runner. Never change it. */
const NAMESPACE = "5f0d6f2e-7a8b-4c1d-9e3f-2a6b8c4d0e1f"

/** The command id of a cause, as `notice:<child>:<turn>`. */
export function causeId(cause: string): string {
  return Bun.randomUUIDv5(cause, NAMESPACE)
}
