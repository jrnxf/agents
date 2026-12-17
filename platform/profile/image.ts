// The image of a run profile (docs/specs/run-profile/spec.md 3.1, 3.6).
//
// The service builds the image file of an approved profile on top of the
// base image, with an empty folder as the build context. The base goes in
// by its image id, as the build argument AGENTS_BASE, so the profile cannot
// name another base, and a new base makes a new build.
//
// The tag is `agents-profile:<first 16 characters of the build key>`. The
// build key is the SHA-256 of the profile hash and the image id of the base.
// The repository name is not in the tag: an image name must be lower case,
// and a repository name may hold upper case or start with a dot.
//
// The service builds the image when the owner approves the profile, and again
// at the start of a run when the image is missing. `agents sandbox ensure
// --profiles` builds every approved profile after a deploy. The sweeper
// removes a profile image that no profile in use needs.

import { createHash } from "node:crypto"

import { defaultImage } from "../define/agent"
import { type ExpectedImage, imageMismatch } from "../sandbox/image-fit"
import { containerfileProblems } from "./containerfile"

import type { ImageLabels } from "../sandbox/types"

/** The repository of each profile image, as Podman lists it. */
export const PROFILE_IMAGE_REPOSITORY = "localhost/agents-profile"

/** The length of the build key in the tag. */
const TAG_LENGTH = 16

/** How many lines of the build output a failure keeps. */
export const BUILD_TAIL_LINES = 40

/**
 * The build key of a profile on a base image: the SHA-256 of the profile
 * hash and the image id of the base. Podman prints an id with or without
 * `sha256:`, and both give one key, so the build at the approval and the
 * build at a run start find the same image.
 */
export function profileBuildKey(
  profileHash: string,
  baseImageId: string,
): string {
  const base = baseImageId
    .trim()
    .toLowerCase()
    .replace(/^sha256:/, "")
  return createHash("sha256").update(`${profileHash}\0${base}`).digest("hex")
}

/** The tag of the image of a build key. */
export function profileImageTag(buildKey: string): string {
  return `${PROFILE_IMAGE_REPOSITORY}:${buildKey.slice(0, TAG_LENGTH)}`
}

/**
 * The arguments of `podman build` for the image of a profile. The context is
 * an empty folder, so the build sees no file but the image file. The build
 * gets the default network of Podman, which it needs to download packages,
 * and no host path. `--pull=never` keeps the base the local image of that id.
 */
export function profileBuildArgs(build: {
  tag: string
  containerfilePath: string
  contextDir: string
  baseImageId: string
}): string[] {
  return [
    "build",
    "--pull=never",
    "--tag",
    build.tag,
    "--file",
    build.containerfilePath,
    `--build-arg=AGENTS_BASE=${build.baseImageId}`,
    build.contextDir,
  ]
}

/**
 * The tags to remove from the tags of `PROFILE_IMAGE_REPOSITORY`: each one
 * that is not the tag of a build key in use. A tag of another shape is not a
 * tag of the service, so it stays.
 */
export function profileTagsToRemove(
  tags: readonly string[],
  keep: ReadonlySet<string>,
): string[] {
  const kept = new Set([...keep].map((key) => key.slice(0, TAG_LENGTH)))
  const shape = new RegExp(`^[0-9a-f]{${TAG_LENGTH}}$`)
  return tags.filter((tag) => shape.test(tag) && !kept.has(tag))
}

/** The approved content that the build needs. */
export type ProfileImageSource = {
  repository: string
  hash: string
  /** Null: the profile has no image file, and the run uses the base. */
  containerfile: string | null
}

export type ProfileImageResult =
  | {
      ok: true
      image: string
      /** `base`: no image file. `present`: the image was there. */
      how: "base" | "present" | "built"
    }
  | {
      ok: false
      /** One sentence for the transcript or the log. */
      reason: string
      /** The last lines of the build output, or empty. */
      output: string
    }

export type ProfileImageDeps = {
  /** The image id of the base image, or undefined when it is missing. */
  baseImageId(): Promise<string | undefined>
  /** The labels of an image, or undefined when it is not on the machine. */
  readLabels(image: string): Promise<ImageLabels | undefined>
  /** Builds one image. The output is the end of what the build printed. */
  build(request: {
    tag: string
    containerfile: string
    baseImageId: string
  }): Promise<{ exitCode: number; output: string }>
  /**
   * Removes a tag. A tag that is not there is no error. Returns false when
   * a container uses the image, so it stays.
   */
  removeTag(image: string): Promise<boolean>
  /** The tags of `PROFILE_IMAGE_REPOSITORY`, without the repository. */
  listTags(): Promise<string[]>
  /** What the image must hold: the labels of the base. Throws when unknown. */
  expected(): ExpectedImage
}

export type ProfileImages = {
  /**
   * The image of a profile: the base when it has no image file, else its
   * tag, built when it is missing. Two calls for one tag share one build.
   */
  ensure(profile: ProfileImageSource): Promise<ProfileImageResult>
  /**
   * Removes each profile image whose build key is not in use. `hashesInUse`
   * gives the profile hashes that runs use or will use. Returns the removed
   * tags.
   */
  sweep(hashesInUse: () => Promise<readonly string[]>): Promise<string[]>
}

export function createProfileImages(deps: ProfileImageDeps): ProfileImages {
  // The builds in flight, by tag. The sweep keeps their tags, and a second
  // call for one tag waits for the first build.
  const inFlight = new Map<string, Promise<ProfileImageResult>>()

  async function fits(image: string): Promise<string | undefined> {
    const labels = await deps.readLabels(image)
    if (labels === undefined) return "is not on this machine"
    return imageMismatch(labels, deps.expected())
  }

  async function build(
    profile: ProfileImageSource & { containerfile: string },
    tag: string,
    baseImageId: string,
  ): Promise<ProfileImageResult> {
    const what = `The image of the profile of ${profile.repository}`
    const present = await fits(tag)
    if (present === undefined) return { ok: true, image: tag, how: "present" }

    const { exitCode, output } = await deps.build({
      tag,
      containerfile: profile.containerfile,
      baseImageId,
    })
    if (exitCode !== 0) {
      return {
        ok: false,
        reason: `${what} did not build: exit ${exitCode}.`,
        output,
      }
    }
    // The checks of the image file refuse `LABEL agents.*`, so the labels of
    // the base reach the image. A check after the build makes sure of it.
    const built = await fits(tag)
    if (built !== undefined) {
      await deps.removeTag(tag)
      return { ok: false, reason: `${what} ${built}.`, output }
    }
    return { ok: true, image: tag, how: "built" }
  }

  return {
    async ensure(profile) {
      const { containerfile } = profile
      if (containerfile === null) {
        return { ok: true, image: defaultImage, how: "base" }
      }
      // The approval checked the text. A check here too keeps a row that an
      // older service approved from a build that this service refuses.
      const problems = containerfileProblems(containerfile)
      if (problems.length > 0) {
        return {
          ok: false,
          reason: `The image file of the profile of ${profile.repository} fails a check: ${problems.join("; ")}.`,
          output: "",
        }
      }
      const baseImageId = await deps.baseImageId()
      if (baseImageId === undefined) {
        return {
          ok: false,
          reason: `The base image ${defaultImage} is not on this machine. Run: agents sandbox ensure`,
          output: "",
        }
      }
      const tag = profileImageTag(profileBuildKey(profile.hash, baseImageId))
      const running = inFlight.get(tag)
      if (running !== undefined) return running
      const work = build({ ...profile, containerfile }, tag, baseImageId)
        .catch((error: unknown): ProfileImageResult => ({
          ok: false,
          reason: `The image of the profile of ${profile.repository} did not build: ${error instanceof Error ? error.message : String(error)}`,
          output: "",
        }))
        .finally(() => inFlight.delete(tag))
      inFlight.set(tag, work)
      return work
    },

    async sweep(hashesInUse) {
      // The list comes before the read of the hashes: the approval writes
      // its row before its build, so a tag on the list has its hash in the
      // read.
      const tags = await deps.listTags()
      if (tags.length === 0) return []
      const baseImageId = await deps.baseImageId()
      // With no base, no key is known, so nothing goes.
      if (baseImageId === undefined) return []
      const keep = new Set(
        (await hashesInUse()).map((hash) => profileBuildKey(hash, baseImageId)),
      )
      for (const tag of inFlight.keys()) {
        keep.add(tag.slice(PROFILE_IMAGE_REPOSITORY.length + 1))
      }
      const removed: string[] = []
      for (const tag of profileTagsToRemove(tags, keep)) {
        if (await deps.removeTag(`${PROFILE_IMAGE_REPOSITORY}:${tag}`)) {
          removed.push(tag)
        }
      }
      return removed
    },
  }
}
