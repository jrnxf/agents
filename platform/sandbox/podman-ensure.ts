// `agents sandbox ensure`: brings the sandbox image and the egress proxy
// image up to date for the installed package, as the last step of a deploy.
// It builds the sandbox image only when the image does not fit, by the same
// check that the service makes at the start of a run (image-fit.ts), and
// pulls the proxy image only when it is absent.
//
// Two runs at one time are safe: each builds the same image from the same
// files, and Podman locks its storage. A build while the service runs is
// safe: the tag moves to the new image, and each running container keeps
// the image that it was made from.

import { tmpdir } from "node:os"

import { defaultImage } from "../define/agent"
import { ENVOY_IMAGE } from "./egress"
import {
  expectedImage,
  type ExpectedImage,
  IMAGE_LABELS_FORMAT,
  imageMismatch,
  parseImageLabels,
} from "./image-fit"
import { buildSandboxImage } from "./podman-image"
import { runPodman } from "./podman-run"
import type { ImageLabels } from "./types"

export type EnsureDeps = {
  /** The labels of an image, or undefined when it is not on the machine. */
  readLabels(image: string): Promise<ImageLabels | undefined>
  /** Builds the sandbox image. Returns the exit code of the build. */
  build(image: string): Promise<number>
  imageExists(image: string): Promise<boolean>
  /** Pulls an image. Returns the exit code of the pull. */
  pull(image: string): Promise<number>
  /** One plain line for the person or the deploy log. */
  print(line: string): void
  printError(line: string): void
}

export type EnsureOptions = {
  /** The tag of the sandbox image. Default: the image of the service. */
  image?: string
  /** The `claude` version that the image must hold. Default: the SDK's. */
  claude?: string | null
  /**
   * The custom `workspace.image` of each agent. Each is built from the
   * sandbox image and keeps its labels, so it goes stale with it. The
   * command cannot build one, and the new one can only come from the image
   * that this command builds, so it warns when one does not fit.
   */
  customImages?: readonly string[]
}

/** Ensures both images. Returns the exit code of the command. */
export async function ensureSandbox(
  deps: EnsureDeps,
  options: EnsureOptions = {}
): Promise<number> {
  const image = options.image ?? defaultImage
  let worked = false

  // A failure names the step, and the command to run by hand.
  const failed = (step: string, why: string, command: string) => {
    deps.printError(`${step} failed: ${why}. Run it by hand: ${command}`)
    return 1
  }

  let expected: ExpectedImage
  try {
    expected = expectedImage(options.claude)
  } catch (error) {
    return failed(
      "The check of the sandbox image",
      message(error),
      "bun install --frozen-lockfile"
    )
  }

  // The pull comes first: a failed pull then leaves the old sandbox image
  // in place, which the running version may still need.
  let present: boolean
  try {
    present = await deps.imageExists(ENVOY_IMAGE)
  } catch (error) {
    return failed(
      "The check of the egress proxy image",
      message(error),
      `podman image exists ${ENVOY_IMAGE}`
    )
  }
  if (!present) {
    deps.print("The egress proxy image is not on this machine. Pulling it.")
    const code = await deps.pull(ENVOY_IMAGE).catch((error: unknown) => {
      deps.printError(message(error))
      return 1
    })
    if (code !== 0) {
      return failed(
        "The pull of the egress proxy image",
        `exit ${code}`,
        `podman pull ${ENVOY_IMAGE}`
      )
    }
    deps.print(`Pulled the egress proxy image ${ENVOY_IMAGE}.`)
    worked = true
  }

  const build = `agents sandbox build`
  let labels: ImageLabels | undefined
  try {
    labels = await deps.readLabels(image)
  } catch (error) {
    return failed(
      "The check of the sandbox image",
      message(error),
      `podman image inspect ${image}`
    )
  }
  const why =
    labels === undefined
      ? "is not on this machine"
      : imageMismatch(labels, expected)
  if (why !== undefined) {
    deps.print(`The sandbox image ${image} ${why}. Building it.`)
    const code = await deps.build(image).catch((error: unknown) => {
      deps.printError(message(error))
      return 1
    })
    if (code !== 0) {
      return failed("The build of the sandbox image", `exit ${code}`, build)
    }
    let built: ImageLabels | undefined
    try {
      built = await deps.readLabels(image)
    } catch (error) {
      return failed(
        "The check of the new sandbox image",
        message(error),
        `podman image inspect ${image}`
      )
    }
    const still =
      built === undefined
        ? "is not on this machine"
        : imageMismatch(built, expected)
    if (still !== undefined) {
      return failed(
        "The build of the sandbox image",
        `the new image ${still}`,
        build
      )
    }
    deps.print(`Built the sandbox image ${image}.`)
    worked = true
  }

  // A run of an agent with a stale custom image fails at its start. The
  // command cannot build that image, so it warns, and the warning names the
  // way to fix it. The check at the start of a run stays the gate.
  let warned = false
  for (const custom of new Set(options.customImages ?? [])) {
    if (custom === image) continue
    let stale: string | undefined
    try {
      const customLabels = await deps.readLabels(custom)
      stale =
        customLabels === undefined
          ? "is not on this machine"
          : imageMismatch(customLabels, expected)
    } catch (error) {
      stale = `cannot be read (${message(error)})`
    }
    if (stale !== undefined) {
      deps.printError(
        `Warning: the custom image ${custom} ${stale}. Each run of an agent with it fails at its start. Build it again from ${image}.`
      )
      warned = true
    }
  }

  if (!worked && !warned) {
    deps.print(
      `The sandbox image ${image} and the egress proxy image are up to date.`
    )
  }
  return 0
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The deps of `ensureSandbox` on this machine's Podman. */
export function podmanEnsureDeps(): EnsureDeps {
  const podman = (args: string[]) => runPodman("podman", args)
  return {
    async readLabels(image) {
      const result = await podman([
        "image",
        "inspect",
        "--format",
        IMAGE_LABELS_FORMAT,
        image,
      ])
      if (result.exitCode !== 0) {
        if (/image not known|no such image/i.test(result.stderr)) {
          return undefined
        }
        throw new Error(result.stderr.trim())
      }
      return parseImageLabels(new TextDecoder().decode(result.stdout))
    },
    build: (image) => buildSandboxImage([], image),
    async imageExists(image) {
      const result = await podman(["image", "exists", image])
      if (result.exitCode === 0) return true
      if (result.exitCode === 1) return false
      throw new Error(result.stderr.trim() || `exit ${result.exitCode}`)
    },
    async pull(image) {
      // The output of the pull goes to the terminal, as for the build.
      const child = Bun.spawn(["podman", "pull", image], {
        cwd: tmpdir(),
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
      })
      return child.exited
    },
    print: (line) => console.log(line),
    printError: (line) => console.error(line),
  }
}
