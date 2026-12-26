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
    /** The skill names of the repository at every commit. Default: none. */
    skills?: string[]
    /** The text of each file of the repository at every commit, by path. */
    files?: Record<string, string>
  } = {},
) {
  const prepared: CloneRun[] = []
  const pinned: CloneRun[] = []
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
          // Empty, so it adds no bytes to the volume of a disk limit test.
          await sandbox.writeFile("/work/.repo-cloned", new Uint8Array())
          return true
        },
        fetch: () =>
          Promise.reject(new Error("The fake mirror fetches no new base.")),
      }
    },
    async pin(run) {
      pinned.push(run)
    },
    receive: () => Promise.reject(new Error("The fake mirror takes no work.")),
    imported: () =>
      Promise.reject(new Error("The fake mirror has imported nothing.")),
    changes: async () => [],
    extra: () => Promise.reject(new Error("The fake mirror fetches no ref.")),
    blob: () => Promise.reject(new Error("The fake mirror has no blob.")),
    // Default: the repository holds no file, so it has no run profile.
    files: async (_repository, _commit, paths) =>
      paths.map((path) => {
        const text = options.files?.[path]
        return text === undefined ? null : new TextEncoder().encode(text)
      }),
    exists: async (_repository, _commit, paths) =>
      paths.map((path) => options.files?.[path] !== undefined),
    forget: async () => 0,
    head: async () => "f".repeat(40),
    skills: async () =>
      (options.skills ?? []).map((name) => ({ name, description: "" })),
  }
  return { mirrors, prepared, pinned }
}

/**
 * A fetch or a clone that goes on until its signal stops it. A signal that a
 * stop aborted before the call ends it at once, as the real clone does: an
 * abort event fires only one time, so a listener added later never hears it.
 */
export function untilStopped(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    // With no signal nothing can stop it, and the test would hang until its
    // timeout with no word on why.
    if (signal === undefined) {
      reject(new Error("untilStopped needs an AbortSignal"))
      return
    }
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    })
  })
}
