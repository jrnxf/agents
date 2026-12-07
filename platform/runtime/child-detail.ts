// The technical detail of a child that failed (kind "process"). The failure
// message keeps the first line of the error. The detail keeps the rest, with
// the facts of the start that the error alone does not name: the CLI version
// and the flags the platform set. A child that exits at startup sends no
// system:init, so the version comes from the manifest of the SDK.

import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import type { Options } from "@anthropic-ai/claude-agent-sdk"

/** The CLI version in the manifest of the SDK, or why it cannot be read. */
export type CliVersion = { version: string } | { error: string }

let cachedVersion: CliVersion | undefined

/**
 * The CLI version that ships with the SDK, or why it cannot be read. The
 * first call fixes the answer for the life of the process.
 */
export function bundledCli(): CliVersion {
  if (cachedVersion === undefined) cachedVersion = readCliVersion()
  return cachedVersion
}

/** The version of the CLI that ships with the SDK, or null if not known. */
export function bundledCliVersion(): string | null {
  const cli = bundledCli()
  return "version" in cli ? cli.version : null
}

/**
 * The version of the CLI in the manifest of the SDK on disk now, or null if
 * not known. A deploy can replace the SDK after this process loaded it.
 */
export function cliVersionOnDisk(): string | null {
  const cli = readCliVersion()
  return "version" in cli ? cli.version : null
}

/** The CLI version in the manifest of the SDK on disk now, or why not. */
export function readCliVersion(): CliVersion {
  let manifest: string
  try {
    const entry = fileURLToPath(
      import.meta.resolve("@anthropic-ai/claude-agent-sdk"),
    )
    manifest = join(dirname(entry), "manifest.json")
  } catch (error) {
    return { error: `the SDK package cannot be found (${firstLine(error)})` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(manifest, "utf8"))
  } catch (error) {
    return { error: `${manifest} cannot be read (${errorCode(error)})` }
  }
  const version = (parsed as { version?: unknown } | null)?.version
  return typeof version === "string"
    ? { version }
    : { error: `${manifest} names no version` }
}

// The code of a file error (ENOENT) names the cause in a word. Its message
// repeats the path.
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === "string" ? code : firstLine(error)
}

function firstLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n")[0] ?? text
}

/**
 * The full error and the start facts of a failed child. `options` is null
 * when the options could not be built.
 */
export function childFailureDetail(
  error: unknown,
  options: Options | null,
  facts: { cliVersion: string | null; executable?: string },
): string {
  const text = (error instanceof Error ? error.message : String(error)).trim()
  // The failure message shows the first line, so the detail starts after it.
  const rest = text.split("\n").slice(1).join("\n").trim()
  const lines = rest === "" ? [] : [rest, ""]
  lines.push(
    facts.executable
      ? `Claude Code: ${facts.executable}`
      : `Claude Code: ${facts.cliVersion ?? "unknown version"}, bundled with the Agent SDK`,
  )
  if (options !== null) {
    if (options.model) lines.push(`Model: ${options.model}`)
    if (options.maxTurns !== undefined)
      lines.push(`Max turns: ${options.maxTurns}`)
    const format = options.outputFormat
    if (format?.type === "json_schema") {
      lines.push(
        `Result schema (--json-schema): ${JSON.stringify(format.schema)}`,
      )
    }
  }
  return lines.join("\n")
}
