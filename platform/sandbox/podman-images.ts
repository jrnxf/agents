// The Podman image commands that `agents sandbox ensure` (podman-ensure.ts)
// and the profile images (podman-profile-image.ts) share.

import { IMAGE_LABELS_FORMAT, parseImageLabels } from "./image-fit"
import { runPodman } from "./podman-run"

import type { ImageLabels } from "./types"

const notKnown = /image not known|no such image/i

function podman(args: string[], timeLimitMs?: number) {
  return runPodman("podman", args, { timeLimitMs })
}

function failure(result: { exitCode: number; stderr: string }): Error {
  return new Error(result.stderr.trim() || `exit ${result.exitCode}`)
}

/** The output of `podman image inspect --format`, or undefined with no image. */
export async function inspectImage(
  image: string,
  format: string,
  timeLimitMs?: number,
): Promise<string | undefined> {
  const result = await podman(
    ["image", "inspect", "--format", format, image],
    timeLimitMs,
  )
  if (result.exitCode !== 0) {
    if (notKnown.test(result.stderr)) return undefined
    throw failure(result)
  }
  return new TextDecoder().decode(result.stdout)
}

/** The labels of an image, or undefined when it is not on the machine. */
export async function readImageLabels(
  image: string,
  timeLimitMs?: number,
): Promise<ImageLabels | undefined> {
  const text = await inspectImage(image, IMAGE_LABELS_FORMAT, timeLimitMs)
  return text === undefined ? undefined : parseImageLabels(text)
}

/**
 * Removes a tag. An image with no other tag goes with it, and `rmi` of one
 * of two tags removes only that tag. A tag that is not there is no error.
 * Returns false when a container uses the image, so it stays.
 */
export async function removeImageTag(
  image: string,
  timeLimitMs?: number,
): Promise<boolean> {
  const result = await podman(["rmi", image], timeLimitMs)
  if (result.exitCode === 0 || notKnown.test(result.stderr)) return true
  if (/in use by a container/i.test(result.stderr)) return false
  throw failure(result)
}

/**
 * The tags of the images of a repository, without the repository. With
 * `label`, only the images with that label (`name=value`).
 */
export async function listImageTags(
  repository: string,
  options: { label?: string; timeLimitMs?: number } = {},
): Promise<string[]> {
  const filters = [`--filter=reference=${repository}`]
  if (options.label !== undefined) {
    filters.push(`--filter=label=${options.label}`)
  }
  const result = await podman(
    ["images", "--format", "{{.Repository}} {{.Tag}}", ...filters],
    options.timeLimitMs,
  )
  if (result.exitCode !== 0) throw failure(result)
  // The filter also lists each other tag of a matched image, so the lines of
  // other repositories go.
  return new TextDecoder()
    .decode(result.stdout)
    .split("\n")
    .map((line) => line.trim().split(" "))
    .filter(([name, tag]) => name === repository && tag !== undefined)
    .map(([, tag]) => tag as string)
}
