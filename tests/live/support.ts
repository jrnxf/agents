// Shared by the live tests. With no token set, a live run uses the stored
// login of the machine, and the CLI then writes its session transcript to
// the real ~/.claude/projects. This helper removes that one folder again.
import { existsSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"

// Claude Code names the folder after the real path of the cwd, with every
// non-alphanumeric character changed to a dash.
export function claudeProjectName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-")
}

// dataDir is the realpath of the mkdtemp dir, such as .../T/live-smoke-5G7sqF.
// The throw is the guard: a wrong cwd must never delete a real project.
export function removeClaudeProject(
  dataDir: string,
  agentId: string,
  projectsDir: string = join(homedir(), ".claude", "projects")
): void {
  const random = basename(dataDir)
  const name = claudeProjectName(join(dataDir, "work", agentId))
  const mark = `-T-${claudeProjectName(random)}-work-`
  if (!/^live-.+-[a-zA-Z0-9]{6}$/.test(random) || !name.includes(mark)) {
    throw new Error(`Refusing to remove the Claude project folder ${name}`)
  }
  const folder = join(projectsDir, name)
  if (existsSync(folder)) rmSync(folder, { recursive: true, force: true })
}
