// The build of the sandbox image (M4 6.2, 6.12), for `agents sandbox build`
// and `agents sandbox ensure`.
// The files of the image ship with the app, so the paths resolve from this
// file, not from the working folder.

import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { defaultImage } from "../define/agent"
import { sandboxBuildHash, sandboxContextDir } from "./image-fit"

/** The `claude` binary that the image gets, from the installed Agent SDK. */
export type ClaudeBinary = {
  /** The folder of the platform package, which holds the file `claude`. */
  dir: string
  version: string
  sha256: string
}

// The host is Linux on x86_64 with glibc (docs/host.md), as is the image.
const PLATFORM = "linux-x64"

type Manifest = {
  version?: unknown
  platforms?: Record<string, { binary?: unknown; checksum?: unknown }>
}

/**
 * Finds the binary of the image in the platform package of the SDK, and
 * checks it against the checksum of the SDK manifest. Throws with the reason
 * when it is missing or does not match.
 */
export async function findClaudeBinary(): Promise<ClaudeBinary> {
  const sdkDir = dirname(
    fileURLToPath(import.meta.resolve("@anthropic-ai/claude-agent-sdk")),
  )
  const manifest = JSON.parse(
    readFileSync(join(sdkDir, "manifest.json"), "utf8"),
  ) as Manifest
  const entry = manifest.platforms?.[PLATFORM]
  if (
    typeof manifest.version !== "string" ||
    entry?.binary !== "claude" ||
    typeof entry.checksum !== "string"
  ) {
    throw new Error(
      `The manifest of the Agent SDK names no claude binary for ${PLATFORM}.`,
    )
  }
  const dir = dirname(
    Bun.resolveSync(
      `@anthropic-ai/claude-agent-sdk-${PLATFORM}/package.json`,
      sdkDir,
    ),
  )
  const hasher = new Bun.CryptoHasher("sha256")
  for await (const chunk of Bun.file(join(dir, "claude")).stream()) {
    hasher.update(chunk)
  }
  const sha256 = hasher.digest("hex")
  if (sha256 !== entry.checksum) {
    throw new Error(
      `The claude binary in ${dir} does not match the checksum of the Agent SDK manifest. Install the packages again with: bun install`,
    )
  }
  return { dir, version: manifest.version, sha256 }
}

/**
 * Builds the image that a workspace agent uses by default, with the output
 * of Podman on the terminal. Extra flags (such as `--no-cache`) go to
 * `podman build` as they are. Returns the exit code of the build, also
 * after a SIGTERM or a SIGINT, which stops the build. `tag` is for a check
 * that must not touch the image of the service.
 */
export async function buildSandboxImage(
  flags: readonly string[] = [],
  tag: string = defaultImage,
): Promise<number> {
  let claude: ClaudeBinary
  try {
    claude = await findClaudeBinary()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
  const build = Bun.spawn(
    [
      "podman",
      "build",
      "--network",
      "host",
      "--tag",
      tag,
      "--file",
      resolve(sandboxContextDir, "Containerfile"),
      `--build-context=claude=${claude.dir}`,
      `--build-arg=CLAUDE_VERSION=${claude.version}`,
      `--build-arg=CLAUDE_SHA256=${claude.sha256}`,
      `--build-arg=AGENTS_BUILD=${sandboxBuildHash()}`,
      ...flags,
      sandboxContextDir,
    ],
    // Podman writes no file to its working folder for a build, but a
    // temporary folder keeps the folder of the user clean in any case.
    { cwd: tmpdir(), stdin: "inherit", stdout: "inherit", stderr: "inherit" },
  )
  // A stop of this command stops the build too. Without it, the build goes
  // on for minutes after the kill, and then tags its image. The build exits
  // non-zero, so the caller goes on to its failure path.
  const stop = () => build.kill("SIGTERM")
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)
  try {
    return await build.exited
  } finally {
    process.off("SIGTERM", stop)
    process.off("SIGINT", stop)
  }
}
