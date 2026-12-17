// The bugs: a run starts on a profile image built on an old base, the build
// of the approval and the build at a run start find two images for one
// profile, the build sees a file of the host or another base, the sweep
// removes an image that a profile in use needs, or two builds of one image
// run at once.

import { describe, expect, test } from "bun:test"

import { defaultImage } from "../define/agent"
import {
  createProfileImages,
  profileBuildArgs,
  profileBuildKey,
  profileImageTag,
  type ProfileImageDeps,
} from "./image"

import type { ImageLabels } from "../sandbox/types"

const HASH_A = "a".repeat(64)
const HASH_B = "b".repeat(64)
const BASE_OLD = "1".repeat(64)
const BASE_NEW = "2".repeat(64)

const CONTAINERFILE = `ARG AGENTS_BASE
FROM \${AGENTS_BASE}
RUN echo hi
`

describe("the build key and the tag", () => {
  test("a new base or a new profile gives a new tag", () => {
    const tag = profileImageTag(profileBuildKey(HASH_A, BASE_OLD))
    expect(tag).toMatch(/^localhost\/agents-profile:[0-9a-f]{16}$/)
    expect(profileImageTag(profileBuildKey(HASH_A, BASE_NEW))).not.toBe(tag)
    expect(profileImageTag(profileBuildKey(HASH_B, BASE_OLD))).not.toBe(tag)
  })

  test("an id with or without sha256: gives one key", () => {
    expect(profileBuildKey(HASH_A, `sha256:${BASE_OLD}`)).toBe(
      profileBuildKey(HASH_A, BASE_OLD),
    )
  })
})

test("the build gets the base by id, an empty context and no host path", () => {
  const args = profileBuildArgs({
    tag: "localhost/agents-profile:0123456789abcdef",
    containerfilePath: "/tmp/x/Containerfile",
    contextDir: "/tmp/x/context",
    baseImageId: BASE_OLD,
  })
  expect(args).toEqual([
    "build",
    "--pull=never",
    "--tag",
    "localhost/agents-profile:0123456789abcdef",
    "--file",
    "/tmp/x/Containerfile",
    `--build-arg=AGENTS_BASE=${BASE_OLD}`,
    "/tmp/x/context",
  ])
})

const FITS: ImageLabels = { claude: "2.1.0", liveOutput: true, build: "b1" }

// A Podman in memory: images by tag, with their labels.
function fakePodman(base: string | undefined) {
  const images = new Map<string, ImageLabels>()
  const builds: string[] = []
  const inUse = new Set<string>()
  let release: () => void = () => {}
  let hold: Promise<void> | null = null
  const deps: ProfileImageDeps = {
    baseImageId: async () => base,
    readLabels: async (image) => images.get(image),
    async build({ tag }) {
      builds.push(tag)
      if (hold !== null) await hold
      images.set(tag, FITS)
      return { exitCode: 0, output: "" }
    },
    async removeTag(image) {
      if (inUse.has(image)) return false
      images.delete(image)
      return true
    },
    listTags: async () =>
      [...images.keys()].map((image) => image.split(":")[1] ?? ""),
    expected: () => ({ claude: "2.1.0", build: "b1" }),
  }
  return {
    deps,
    images,
    builds,
    inUse,
    holdBuilds() {
      hold = new Promise((resolve) => {
        release = resolve
      })
    },
    release: () => release(),
  }
}

describe("ensure", () => {
  test("a profile with no image file uses the base, with no build", async () => {
    const podman = fakePodman(BASE_OLD)
    const result = await createProfileImages(podman.deps).ensure({
      repository: "o/r",
      hash: HASH_A,
      containerfile: null,
    })
    expect(result).toEqual({ ok: true, image: defaultImage, how: "base" })
    expect(podman.builds).toEqual([])
  })

  test("two calls for one profile share one build", async () => {
    const podman = fakePodman(BASE_OLD)
    podman.holdBuilds()
    const images = createProfileImages(podman.deps)
    const profile = {
      repository: "o/r",
      hash: HASH_A,
      containerfile: CONTAINERFILE,
    }
    const first = images.ensure(profile)
    const second = images.ensure(profile)
    await Bun.sleep(0)
    podman.release()
    const results = await Promise.all([first, second])
    expect(podman.builds).toHaveLength(1)
    expect(results.every((r) => r.ok && r.how === "built")).toBe(true)
    // The next call finds the image.
    expect(await images.ensure(profile)).toMatchObject({ how: "present" })
    expect(podman.builds).toHaveLength(1)
  })

  test("an image that lost the labels of the base fails and goes", async () => {
    const podman = fakePodman(BASE_OLD)
    podman.deps.build = async ({ tag }) => {
      podman.images.set(tag, { ...FITS, build: null })
      return { exitCode: 0, output: "" }
    }
    const result = await createProfileImages(podman.deps).ensure({
      repository: "o/r",
      hash: HASH_A,
      containerfile: CONTAINERFILE,
    })
    expect(result.ok).toBe(false)
    expect(podman.images.size).toBe(0)
  })

  test("an image file that fails a check is not built", async () => {
    const podman = fakePodman(BASE_OLD)
    const result = await createProfileImages(podman.deps).ensure({
      repository: "o/r",
      hash: HASH_A,
      containerfile: "FROM debian\nCOPY . /x\n",
    })
    expect(result.ok).toBe(false)
    expect(podman.builds).toEqual([])
  })
})

describe("the sweep", () => {
  const tagOf = (hash: string, base: string) =>
    profileImageTag(profileBuildKey(hash, base))

  test("removes the images of an old base and of an old profile, and keeps the current one", async () => {
    const podman = fakePodman(BASE_NEW)
    for (const tag of [
      tagOf(HASH_A, BASE_OLD),
      tagOf(HASH_B, BASE_NEW),
      tagOf(HASH_A, BASE_NEW),
      "localhost/agents-profile:mine",
    ]) {
      podman.images.set(tag, FITS)
    }
    await createProfileImages(podman.deps).sweep(async () => [HASH_A])
    expect([...podman.images.keys()].toSorted()).toEqual(
      [tagOf(HASH_A, BASE_NEW), "localhost/agents-profile:mine"].toSorted(),
    )
  })

  test("keeps an image that a container uses, and an image that builds now", async () => {
    const podman = fakePodman(BASE_NEW)
    const used = tagOf(HASH_B, BASE_NEW)
    podman.images.set(used, FITS)
    podman.inUse.add(used)
    podman.holdBuilds()
    const images = createProfileImages(podman.deps)
    const building = images.ensure({
      repository: "o/r",
      hash: HASH_A,
      containerfile: CONTAINERFILE,
    })
    await Bun.sleep(0)
    // A Podman that shows the tag of a build before its end.
    podman.images.set(tagOf(HASH_A, BASE_NEW), FITS)
    expect(await images.sweep(async () => [])).toEqual([])
    podman.release()
    await building
    expect(podman.images.has(used)).toBe(true)
    expect(podman.images.has(tagOf(HASH_A, BASE_NEW))).toBe(true)
  })

  test("removes nothing when the base is missing", async () => {
    const podman = fakePodman(undefined)
    podman.images.set(tagOf(HASH_A, BASE_OLD), FITS)
    expect(
      await createProfileImages(podman.deps).sweep(async () => []),
    ).toEqual([])
    expect(podman.images.size).toBe(1)
  })
})
