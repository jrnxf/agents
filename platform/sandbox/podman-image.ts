// The build of the sandbox image (M4 6.2), for `agents sandbox build`. The
// files of the image ship with the app, so the paths resolve from this file,
// not from the working folder.

import { resolve } from "node:path"
import { tmpdir } from "node:os"

import { defaultImage } from "../define/agent"

/** The folder that holds the Containerfile and the files that it copies. */
export const sandboxContextDir = resolve(import.meta.dir, "../../sandbox")

/**
 * Builds the image that a workspace agent uses by default, with the output
 * of Podman on the terminal. Extra flags (such as `--no-cache`) go to
 * `podman build` as they are. Returns the exit code of the build.
 */
export async function buildSandboxImage(
  flags: readonly string[] = []
): Promise<number> {
  const build = Bun.spawn(
    [
      "podman",
      "build",
      "--network",
      "host",
      "--tag",
      defaultImage,
      "--file",
      resolve(sandboxContextDir, "Containerfile"),
      ...flags,
      sandboxContextDir,
    ],
    // Podman writes no file to its working folder for a build, but a
    // temporary folder keeps the folder of the user clean in any case.
    { cwd: tmpdir(), stdin: "inherit", stdout: "inherit", stderr: "inherit" }
  )
  return build.exited
}
