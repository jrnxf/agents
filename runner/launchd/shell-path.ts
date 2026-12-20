// The `PATH` of a thread (runner issue 07, item 7). launchd gives a job only
// the standard utilities path, so the agent would not find the owner's
// tools. At start the runner reads the `PATH` of the owner's login shell,
// with `-i`: `-l` alone misses what `.zshrc` adds. Measured on 2026-12-20 on
// a zsh with a version manager: `-l -c` gave 12 entries in 0.28s, `-l -i -c`
// gave 24 in 0.63s, and only `-i` found `~/.local/bin`, `~/.bun/bin` and the
// Postgres tools. `-i` can print text or wait for input, so the read has a
// time limit, takes the last line, and keeps the `PATH` it had on a failure.
import { spawn } from "node:child_process"

/** The time limit of the read, in ms. */
export const SHELL_PATH_LIMIT_MS = 5_000

/**
 * The `PATH` of the login shell, or null when the read fails or takes too
 * long. stdin is closed, so a shell that waits for input ends at the limit.
 */
export function readShellPath(
  shell: string | undefined = process.env.SHELL,
  { limit = SHELL_PATH_LIMIT_MS }: { limit?: number } = {},
): Promise<string | null> {
  if (shell === undefined || shell === "") return Promise.resolve(null)
  return new Promise((resolve) => {
    let out = ""
    // A group of its own, so the time limit ends what the rc files started.
    const child = spawn(shell, ["-l", "-i", "-c", "printenv PATH"], {
      stdio: ["ignore", "pipe", "ignore"],
      detached: true,
    })
    const timer = setTimeout(() => {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch {
          // It ended already.
        }
      }
      resolve(null)
    }, limit)
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8")
    })
    child.on("error", () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      const last = out.trim().split("\n").at(-1)?.trim() ?? ""
      resolve(code === 0 && last.includes("/") ? last : null)
    })
  })
}
