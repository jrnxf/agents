// The deps of the profile images (platform/profile/image.ts) on this machine's rootless
// Podman, for the service and for `agents sandbox ensure --profiles`.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { defaultImage } from "../define/agent"
import {
  BUILD_TAIL_LINES,
  PROFILE_IMAGE_REPOSITORY,
  profileBuildArgs,
  type ProfileImageDeps,
} from "../profile/image"
import { bundledCli } from "../runtime/child-detail"
import {
  expectedImage,
  IMAGE_LABELS_FORMAT,
  parseImageLabels,
} from "./image-fit"
import { LIST_LIMIT_MS, runPodman } from "./podman-run"

const notKnown = /image not known|no such image/i

function podman(args: string[], timeLimitMs?: number) {
  return runPodman("podman", args, { timeLimitMs })
}

function failure(result: { exitCode: number; stderr: string }): Error {
  return new Error(result.stderr.trim() || `exit ${result.exitCode}`)
}

/**
 * The deps on Podman. `onOutput` gets the build output as it comes, such as
 * the terminal of `agents sandbox ensure --profiles`.
 */
export function podmanProfileImageDeps(
  options: { onOutput?: (text: string) => void } = {},
): ProfileImageDeps {
  const cli = bundledCli()
  return {
    async baseImageId() {
      const result = await podman(
        ["image", "inspect", "--format", "{{.Id}}", defaultImage],
        LIST_LIMIT_MS,
      )
      if (result.exitCode !== 0) {
        if (notKnown.test(result.stderr)) return undefined
        throw failure(result)
      }
      const id = new TextDecoder().decode(result.stdout).trim()
      return id === "" ? undefined : id
    },

    async readLabels(image) {
      const result = await podman(
        ["image", "inspect", "--format", IMAGE_LABELS_FORMAT, image],
        LIST_LIMIT_MS,
      )
      if (result.exitCode !== 0) {
        if (notKnown.test(result.stderr)) return undefined
        throw failure(result)
      }
      return parseImageLabels(new TextDecoder().decode(result.stdout))
    },

    async build({ tag, containerfile, baseImageId }) {
      // The image file sits beside the context, never in it, so the context
      // is an empty folder.
      const dir = await mkdtemp(join(tmpdir(), "agents-profile-"))
      try {
        const containerfilePath = join(dir, "Containerfile")
        const contextDir = join(dir, "context")
        await writeFile(containerfilePath, containerfile)
        await mkdir(contextDir)
        const args = profileBuildArgs({
          tag,
          containerfilePath,
          contextDir,
          baseImageId,
        })
        const child = Bun.spawn(["podman", ...args], {
          cwd: tmpdir(),
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        })
        let tail = ""
        const keep = (text: string) => {
          options.onOutput?.(text)
          tail = (tail + text)
            .split("\n")
            .slice(-BUILD_TAIL_LINES - 1)
            .join("\n")
        }
        const read = async (stream: ReadableStream<Uint8Array>) => {
          const decoder = new TextDecoder()
          for await (const chunk of stream) {
            keep(decoder.decode(chunk, { stream: true }))
          }
        }
        const [exitCode] = await Promise.all([
          child.exited,
          read(child.stdout),
          read(child.stderr),
        ])
        return { exitCode, output: tail.trimEnd() }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },

    async removeTag(image) {
      const result = await podman(["rmi", image], LIST_LIMIT_MS)
      if (result.exitCode === 0 || notKnown.test(result.stderr)) return true
      if (/in use by a container/i.test(result.stderr)) return false
      throw failure(result)
    },

    async listTags() {
      // The filter also lists each other tag of a matched image, so the
      // lines of other repositories go.
      const result = await podman(
        [
          "images",
          "--format",
          "{{.Repository}} {{.Tag}}",
          "--filter",
          `reference=${PROFILE_IMAGE_REPOSITORY}`,
        ],
        LIST_LIMIT_MS,
      )
      if (result.exitCode !== 0) throw failure(result)
      return new TextDecoder()
        .decode(result.stdout)
        .split("\n")
        .map((line) => line.trim().split(" "))
        .filter(
          ([name, tag]) =>
            name === PROFILE_IMAGE_REPOSITORY && tag !== undefined,
        )
        .map(([, tag]) => tag as string)
    },

    expected() {
      if ("error" in cli) {
        throw new Error(
          `The claude version of the Agent SDK cannot be read: ${cli.error}. Install the dependencies again, then restart the service.`,
        )
      }
      return expectedImage(cli.version)
    },
  }
}
