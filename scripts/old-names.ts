// The old-name check of the tiller identifiers spec (section 3.0). It fails
// on a name that rename slice 1 changed: the bundle id, the launch agent
// label, the runner binary, the data and log folders, the link scheme and
// the client name. Each later slice adds its own patterns here.
import process from "node:process"

/** The old names of slice 1. */
export const OLD_NAME = new RegExp(
  [
    String.raw`agents-runner`,
    String.raw`com\.github\.jrnxf\.agents`,
    String.raw`Application\\? Support/[Aa]gents\b`,
    String.raw`Logs/agents\b`,
    String.raw`agents://`,
    String.raw`DATA_FOLDER\s*=\s*"Agents"`,
    String.raw`(share|state)/agents\b`,
    String.raw`XDG_(DATA|STATE)_HOME/agents\b`,
    String.raw`clientInfo:\s*\{\s*name:\s*"agents"`,
  ].join("|"),
)

/** The record of the rename, and this check itself. */
const SKIPPED = [
  "docs/specs/tiller-identifiers/",
  "scripts/old-names.ts",
  "scripts/old-names.test.ts",
]

/** The lines that must keep an old name, so an install can clear it. */
const KEPT: Record<string, string> = {
  "runner/launchd/plist.ts": `export const OLD_LABELS: readonly string[] = ["com.github.jrnxf.agents.runner"]`,
  "runner/launchd/paths.ts": `export const OLD_BINARY_FILE = "agents-runner"`,
}

/** Each line of `text` with an old name, as `path:line: text`. */
export function oldNames(path: string, text: string): string[] {
  if (SKIPPED.some((skip) => path.startsWith(skip))) return []
  const found: string[] = []
  for (const [index, line] of text.split("\n").entries()) {
    if (!OLD_NAME.test(line) || KEPT[path] === line) continue
    found.push(`${path}:${index + 1}: ${line.trim()}`)
  }
  return found
}

if (import.meta.main) {
  const listed = Bun.spawnSync(["git", "ls-files", "-z"], { stderr: "inherit" })
  if (listed.exitCode !== 0) process.exit(1)
  const found: string[] = []
  for (const path of listed.stdout.toString().split("\0")) {
    if (path === "") continue
    const file = Bun.file(path)
    // A file that git tracks can be gone from the work tree before a commit.
    if (!(await file.exists())) continue
    const text = await file.text()
    if (text.includes("\0")) continue
    found.push(...oldNames(path, text))
  }
  if (found.length > 0) {
    console.log(found.join("\n"))
    console.log(
      `\n${found.length} line(s) hold an old name (the tiller identifiers spec, section 3.0).`,
    )
    process.exit(1)
  }
}
