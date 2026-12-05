// The technical detail of a child that failed (kind "process"). The failure
// message keeps the first line of the error. The detail keeps the rest, with
// the facts of the start that the error alone does not name: the CLI version
// and the flags the platform set. A child that exits at startup sends no
// system:init, so the version comes from the manifest of the SDK.

import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import type { Options } from "@anthropic-ai/claude-agent-sdk"

let cachedVersion: string | null | undefined

/** The version of the CLI that ships with the SDK, or null if not known. */
export function bundledCliVersion(): string | null {
  if (cachedVersion === undefined) cachedVersion = cliVersionOnDisk()
  return cachedVersion
}

/**
 * The version of the CLI in the manifest of the SDK on disk now, or null if
 * not known. A deploy can replace the SDK after this process loaded it.
 */
export function cliVersionOnDisk(): string | null {
  try {
    const entry = fileURLToPath(
      import.meta.resolve("@anthropic-ai/claude-agent-sdk")
    )
    const manifest = JSON.parse(
      readFileSync(join(dirname(entry), "manifest.json"), "utf8")
    ) as { version?: unknown }
    return typeof manifest.version === "string" ? manifest.version : null
  } catch {
    return null
  }
}

/**
 * The full error and the start facts of a failed child. `options` is null
 * when the options could not be built.
 */
export function childFailureDetail(
  error: unknown,
  options: Options | null,
  facts: { cliVersion: string | null; executable?: string }
): string {
  const text = (error instanceof Error ? error.message : String(error)).trim()
  // The failure message shows the first line, so the detail starts after it.
  const rest = text.split("\n").slice(1).join("\n").trim()
  const lines = rest === "" ? [] : [rest, ""]
  lines.push(
    facts.executable
      ? `Claude Code: ${facts.executable}`
      : `Claude Code: ${facts.cliVersion ?? "unknown version"}, bundled with the Agent SDK`
  )
  if (options !== null) {
    if (options.model) lines.push(`Model: ${options.model}`)
    if (options.maxTurns !== undefined)
      lines.push(`Max turns: ${options.maxTurns}`)
    const format = options.outputFormat
    if (format?.type === "json_schema") {
      lines.push(
        `Result schema (--json-schema): ${JSON.stringify(format.schema)}`
      )
    }
  }
  return lines.join("\n")
}
