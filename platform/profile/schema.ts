// The run profile of a repository (docs/specs/run-profile/spec.md 3.1): the
// limits of its sandbox and its check command, in `.agents/profile.jsonc`.
//
// This zod schema is the one source of truth. The JSON Schema in
// schemas/run-profile.v1.schema.json is written from it for the editor, and a
// test fails when the two differ.

import { z } from "zod"

import { workspaceBounds, type WorkspaceLimits } from "../define/agent"

/** The version of the profile file that this service reads. */
export const PROFILE_VERSION = 1

/** The public address of the JSON Schema that a profile names in `$schema`. */
export const PROFILE_SCHEMA_URL =
  "https://raw.githubusercontent.com/jrnxf/agents/main/schemas/run-profile.v1.schema.json"

/**
 * The JSON Schema file in the repository, from its root. The `v1` is the
 * profile version: a new version gets a new file, so an old address stays.
 */
export const PROFILE_SCHEMA_FILE = "schemas/run-profile.v1.schema.json"

const limitText: Record<keyof WorkspaceLimits, string> = {
  memoryMb: "The memory of the sandbox, in MB.",
  cpus: "The processors of the sandbox.",
  pids: "The most processes in the sandbox at once.",
  diskGb: "The disk of the workspace, in GB.",
  commandSec: "The longest time of one command, and of one check step, in s.",
}

function limit(name: keyof WorkspaceLimits) {
  const bound = workspaceBounds[name]
  return z
    .number()
    .int()
    .min(1)
    .max(bound.max)
    .optional()
    .describe(
      `${limitText[name]} From 1 to ${bound.max}. With none, the platform default: ${bound.default}.`,
    )
}

const limits = z
  .strictObject({
    memoryMb: limit("memoryMb"),
    cpus: limit("cpus"),
    pids: limit("pids"),
    diskGb: limit("diskGb"),
    commandSec: limit("commandSec"),
  })
  .describe(
    "The limits of the sandbox of a run. A missing one takes the platform default.",
  )

const step = z
  .strictObject({
    name: z
      .string()
      .min(1)
      .max(40)
      .describe(
        "The name of the step in the check block, up to 40 characters.",
      ),
    run: z
      .array(z.string().min(1))
      .min(1)
      .describe(
        "The command as an argument list, not a shell line. The first item is the program.",
      ),
  })
  .describe("One step of the check.")

// A path of the repository, relative to its root. A folder ends with "/".
// A regex, not a refine, so the JSON Schema gets it as its pattern: no "/"
// at the start, no backslash, and no part that is "." or "..".
const repositoryPath = z
  .string()
  .min(1)
  .regex(
    /^(?![\s\S]*\\)(?!(?:[\s\S]*\/)?\.{1,2}(?:\/|$))[^/]/,
    "It must be a path in the repository, relative to its root, with no . or .. part",
  )

export const runProfileSchema = z
  .strictObject({
    $schema: z
      .string()
      .optional()
      .describe(
        "The address of this JSON Schema, for the editor. The service ignores it.",
      ),
    version: z
      .literal(PROFILE_VERSION)
      .describe("The version of the profile file."),
    limits: limits.optional(),
    check: z
      .array(step)
      .optional()
      .describe(
        "The check of the repository: steps that run one after the other and prove the work of a run.",
      ),
    checkFiles: z
      .array(repositoryPath)
      .optional()
      .describe(
        'The paths that the check steps depend on. A folder ends with "/". A pull request that changes one says so on its card.',
      ),
  })
  .superRefine((profile, ctx) => {
    const seen = new Set<string>()
    for (const [index, { name }] of (profile.check ?? []).entries()) {
      if (seen.has(name)) {
        ctx.addIssue({
          code: "custom",
          path: ["check", index, "name"],
          message: `Two check steps have the name "${name}"`,
        })
      }
      seen.add(name)
    }
  })
  .describe(
    "The run profile of a repository: the limits of its sandbox and its check.",
  )

export type RunProfile = z.infer<typeof runProfileSchema>
export type CheckStep = z.infer<typeof step>

/**
 * The reasons why a parsed profile file does not fit the schema, or none. A
 * file with another `version` gets only the version line, as the rest of the
 * schema may not hold for it.
 */
export function profileProblems(
  value: unknown,
): { profile: RunProfile; reasons: [] } | { profile: null; reasons: string[] } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { profile: null, reasons: ["The profile must be a JSON object"] }
  }
  if ("version" in value && value.version !== PROFILE_VERSION) {
    return {
      profile: null,
      reasons: [
        `version: ${JSON.stringify(value.version)} is not known. This service reads version ${PROFILE_VERSION}`,
      ],
    }
  }
  const parsed = runProfileSchema.safeParse(value)
  if (parsed.success) return { profile: parsed.data, reasons: [] }
  return {
    profile: null,
    reasons: parsed.error.issues.map((issue) =>
      issue.path.length === 0
        ? issue.message
        : `${issue.path.join(".")}: ${issue.message}`,
    ),
  }
}

/** The limits of a profile, with the platform default for each missing one. */
export function profileLimits(profile: RunProfile): WorkspaceLimits {
  const given = profile.limits ?? {}
  return {
    memoryMb: given.memoryMb ?? workspaceBounds.memoryMb.default,
    cpus: given.cpus ?? workspaceBounds.cpus.default,
    pids: given.pids ?? workspaceBounds.pids.default,
    diskGb: given.diskGb ?? workspaceBounds.diskGb.default,
    commandSec: given.commandSec ?? workspaceBounds.commandSec.default,
  }
}

/**
 * The JSON Schema of the profile, for the editor. Draft 7, as for the result
 * schemas of agents.
 */
export function profileJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(runProfileSchema, { target: "draft-7", io: "input" })
}
