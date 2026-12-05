// A mirror with no git, for the tests of runs with a workspace. The fake
// sandbox runs no command, so its clone writes only the file that says that a
// clone was made.

import type { CloneRun, Mirrors } from "../../platform/repo/mirror"

export function fakeMirrors(
  options: {
    /** What happens during a fetch into the mirror, such as a wait. */
    fetching?: (signal: AbortSignal | undefined) => Promise<void>
    /** What happens during a clone, such as a wait or a failure. */
    cloning?: (signal: AbortSignal | undefined) => Promise<void>
    /** The files that a clone writes, by their path in the workspace. */
    files?: Record<string, string>
  } = {}
) {
  const prepared: CloneRun[] = []
  const mirrors: Mirrors = {
    async prepare(run, signal) {
      prepared.push(run)
      await options.fetching?.(signal)
      // A new head of the default branch at each call with no base commit.
      const baseCommit =
        run.baseCommit ?? String(prepared.length).padStart(40, "0")
      return {
        baseCommit,
        async clone(sandbox, signal) {
          await options.cloning?.(signal)
          for (const [path, content] of Object.entries(options.files ?? {})) {
            await sandbox.writeFile(path, new TextEncoder().encode(content))
          }
          // Empty, so it adds no bytes to the volume of a disk limit test.
          await sandbox.writeFile("/work/.repo-cloned", new Uint8Array())
          return true
        },
      }
    },
    receive: () => Promise.reject(new Error("The fake mirror takes no work.")),
    imported: () =>
      Promise.reject(new Error("The fake mirror has imported nothing.")),
    blob: () => Promise.reject(new Error("The fake mirror has no blob.")),
    forget: async () => 0,
  }
  return { mirrors, prepared }
}

/** A fetch or a clone that goes on until its signal stops it. */
export function untilStopped(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason))
  })
}
