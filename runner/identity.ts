// The name of the runner: the computer name of the Mac, read at each start.
// The store keeps the id of the runner, not its name, so a rename of the Mac
// shows at the next start.
import { hostname } from "node:os"

/** How long `scutil` may take before the name falls back to the host name. */
const TIME_LIMIT_MS = 2000

/**
 * The computer name of the Mac (`scutil --get ComputerName`), trimmed. When
 * the command fails, times out or gives no name, the host name of the OS.
 */
export async function runnerName(): Promise<string> {
  try {
    const child = Bun.spawn(["/usr/sbin/scutil", "--get", "ComputerName"], {
      stdout: "pipe",
      stderr: "ignore",
      timeout: TIME_LIMIT_MS,
    })
    const [output, code] = await Promise.all([
      new Response(child.stdout).text(),
      child.exited,
    ])
    const name = output.trim()
    if (code === 0 && name !== "") return name
  } catch {
    // No scutil on this OS: the host name below.
  }
  return hostname()
}
