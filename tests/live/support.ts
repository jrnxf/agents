// Shared by the live tests. With no token set, a live run uses the stored
// login of the machine, and the CLI then writes its session transcript to
// the real ~/.claude/projects. This helper removes that one folder again.
import { existsSync, realpathSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

// Claude Code names the folder after the real path of the cwd, with every
// non-alphanumeric character changed to a dash.
export function claudeProjectName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-")
}

// dataDir is the realpath of the mkdtemp dir, such as /tmp/live-smoke-5G7sqF
// on Linux or /private/var/folders/.../T/live-smoke-5G7sqF on macOS.
// The throw is the guard: a wrong cwd must never delete a real project.
export function removeClaudeProject(
  dataDir: string,
  agentId: string,
  projectsDir: string = join(homedir(), ".claude", "projects"),
): void {
  const work = join(dataDir, "work")
  const cwd = join(work, agentId)
  const name = claudeProjectName(cwd)
  if (
    !/^live-.+-[a-zA-Z0-9]{6}$/.test(basename(dataDir)) ||
    dirname(dataDir) !== realpathSync(tmpdir()) ||
    dirname(cwd) !== work
  ) {
    throw new Error(`Refusing to remove the Claude project folder ${name}`)
  }
  const folder = join(projectsDir, name)
  if (existsSync(folder)) rmSync(folder, { recursive: true, force: true })
}
