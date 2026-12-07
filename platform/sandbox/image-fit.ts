// Whether an image fits the installed service (M4 6.12). The service checks a
// run's image with these functions at the start of a run, and
// `agents sandbox ensure` checks the default image with the same ones, so the
// two cannot disagree.

import { createHash } from "node:crypto"
import { lstatSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve, sep } from "node:path"

import { bundledCli } from "../runtime/child-detail"
import {
  BUILD_LABEL,
  CLAUDE_LABEL,
  LIVE_OUTPUT_LABEL,
  type ImageLabels,
} from "./types"

/** The folder that holds the Containerfile and the files that it copies. */
export const sandboxContextDir = resolve(import.meta.dir, "../../sandbox")

/** What an image must hold to fit this service. */
export type ExpectedImage = {
  claude: string
  build: string
}

/** The `--format` of `podman image inspect` that `parseImageLabels` reads. */
export const IMAGE_LABELS_FORMAT = [
  CLAUDE_LABEL,
  LIVE_OUTPUT_LABEL,
  BUILD_LABEL,
]
  .map((label) => `{{index .Labels "${label}"}}`)
  .join("|")

// One label from the format output: an image without it prints nothing or
// `<no value>`.
function labelValue(part: string | undefined): string | null {
  return part === undefined || part === "" || part === "<no value>"
    ? null
    : part
}

/** The labels from the output of `IMAGE_LABELS_FORMAT`. */
export function parseImageLabels(output: string): ImageLabels {
  const [claude, live, build] = output.trim().split("|")
  return {
    claude: labelValue(claude),
    liveOutput: live === "1",
    build: labelValue(build),
  }
}

let cachedHash: { hash: string } | { error: Error } | undefined

/**
 * The hash of every file in the build folder: its path and its bytes. The
 * build writes it into `BUILD_LABEL`, so a change of the Containerfile, or
 * of a file that it copies, makes the image stale. The `claude` binary is
 * not in it: `CLAUDE_LABEL` covers it. The first call fixes the hash, or
 * the failure to read it, for the life of the process: files that a deploy
 * writes later must not change what this process accepts.
 */
export function sandboxBuildHash(): string {
  if (cachedHash === undefined) {
    try {
      cachedHash = { hash: buildFilesHash() }
    } catch (error) {
      cachedHash = {
        error: new Error(
          `The service cannot read its sandbox build files in ${sandboxContextDir}: ${error instanceof Error ? error.message : String(error)}. Install the service again, then restart it.`,
        ),
      }
    }
  }
  if ("error" in cachedHash) throw cachedHash.error
  return cachedHash.hash
}

/**
 * The hash of the build files on disk now. It differs from
 * `sandboxBuildHash` when a deploy changed the files after the start.
 * A hidden file, such as `.DS_Store`, and a link are not build files.
 */
export function buildFilesHash(): string {
  const hash = createHash("sha256")
  const files = readdirSync(sandboxContextDir, { recursive: true })
    .map(String)
    .filter(
      (path) =>
        !path.split(sep).some((part) => part.startsWith(".")) &&
        lstatSync(join(sandboxContextDir, path)).isFile(),
    )
    .toSorted()
  for (const path of files) {
    const bytes = readFileSync(join(sandboxContextDir, path))
    hash.update(`${path}\0${bytes.length}\0`)
    hash.update(bytes)
  }
  return hash.digest("hex")
}

/**
 * What the image of this service must hold: the `claude` of its SDK, and the
 * hash of its build files. The caller reads the version: only it knows the
 * fix when the SDK names none, which a build of the image cannot fix.
 */
export function expectedImage(claude: string): ExpectedImage {
  return { claude, build: sandboxBuildHash() }
}

/**
 * Why no run with a sandbox can start, one line each for the log, or none.
 * The service reads its SDK version and its build files at its start and
 * keeps them, so an install alone does not fix either: the service must
 * restart. Call it at the start of the service.
 */
export function sandboxStartProblems(): string[] {
  const problems: string[] = []
  const cli = bundledCli()
  if ("error" in cli) {
    problems.push(
      `The service cannot read the claude version of its Agent SDK: ${cli.error}. Each run with a sandbox fails until you install the dependencies of the service again and restart it.`,
    )
  }
  try {
    sandboxBuildHash()
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error))
  }
  return problems
}

/**
 * Why an image does not fit, as the end of a sentence that starts with the
 * image name, or undefined when it fits.
 */
export function imageMismatch(
  labels: ImageLabels,
  expected: ExpectedImage,
): string | undefined {
  if (labels.claude !== expected.claude) {
    return `holds claude ${labels.claude ?? "of no known version"}, and the service needs ${expected.claude}`
  }
  if (!labels.liveOutput) {
    return "has no live-output command, which the service needs"
  }
  if (labels.build !== expected.build) {
    return labels.build === null
      ? "has no hash of its build files, so it is from an older build"
      : "was built from other build files than the service has"
  }
  return undefined
}
