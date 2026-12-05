import { describe, expect, test } from "bun:test"

import { ENVOY_IMAGE } from "./egress"
import { ensureSandbox, type EnsureDeps } from "./podman-ensure"
import { sandboxBuildHash } from "./image-fit"
import type { ImageLabels } from "./types"

const CLAUDE = "2.0.0"
const fitting: ImageLabels = {
  claude: CLAUDE,
  liveOutput: true,
  build: sandboxBuildHash(),
}

// A Podman with one sandbox image and a set of other images. A build gives
// the sandbox image `built` and exits with `buildCode`.
function fakePodman(
  start: ImageLabels | undefined,
  options: {
    buildCode?: number
    built?: ImageLabels
    envoy?: boolean
    custom?: Record<string, ImageLabels>
  } = {}
) {
  let labels = start
  const images = new Set(options.envoy === false ? [] : [ENVOY_IMAGE])
  const builds: string[] = []
  const pulls: string[] = []
  const out: string[] = []
  const err: string[] = []
  const deps: EnsureDeps = {
    readLabels: async (image) =>
      image === "agents-sandbox:2" ? labels : options.custom?.[image],
    build: async (image) => {
      builds.push(image)
      const code = options.buildCode ?? 0
      if (code === 0) labels = options.built ?? fitting
      return code
    },
    imageExists: async (image) => images.has(image),
    pull: async (image) => {
      pulls.push(image)
      images.add(image)
      return 0
    },
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
  }
  return { deps, builds, pulls, out, err }
}

const run = (deps: EnsureDeps) => ensureSandbox(deps, { claude: CLAUDE })

describe("agents sandbox ensure", () => {
  // Bug: "a deploy that changed only the Containerfile kept the old image",
  // and the service then refused every run with a workspace.
  test.each<[string, ImageLabels | undefined]>([
    ["is absent", undefined],
    ["holds another claude", { ...fitting, claude: "1.0.0" }],
    ["has no live-output", { ...fitting, liveOutput: false }],
    ["is from other build files", { ...fitting, build: "old" }],
  ])("builds an image that %s", async (_, labels) => {
    const podman = fakePodman(labels)
    expect(await run(podman.deps)).toBe(0)
    expect(podman.builds).toEqual(["agents-sandbox:2"])
  })

  // Bug: "each deploy rebuilds the image", which takes minutes and a
  // network for nothing.
  test("does no work when both images fit", async () => {
    const podman = fakePodman(fitting)
    expect(await run(podman.deps)).toBe(0)
    expect(podman.builds).toEqual([])
    expect(podman.pulls).toEqual([])
    expect(podman.out).toHaveLength(1)
  })

  // Bug: "a deploy that changed ENVOY_IMAGE kept the old proxy image", and
  // each run with an egress list then failed at its start.
  test("pulls the proxy image of the package when it is absent", async () => {
    const podman = fakePodman(fitting, { envoy: false })
    expect(await run(podman.deps)).toBe(0)
    expect(podman.pulls).toEqual([ENVOY_IMAGE])
  })

  // Bug: "a change of the Containerfile made ensure report success", and
  // then each run of an agent with a custom image built from the old
  // sandbox image failed at its start, with no word in the deploy log.
  test("warns when a custom image is from the old sandbox image", async () => {
    const podman = fakePodman(
      { ...fitting, build: "old" },
      { custom: { "mine:1": { ...fitting, build: "old" } } }
    )
    const code = await ensureSandbox(podman.deps, {
      claude: CLAUDE,
      customImages: ["mine:1"],
    })
    expect(code).toBe(0)
    expect(podman.builds).toEqual(["agents-sandbox:2"])
    expect(podman.err.join("\n")).toContain("mine:1")
  })

  // Bug: "a failed build let the deploy restart the service", which then
  // failed late, at the first run with a workspace.
  test("exits non-zero with the hand command when the build fails", async () => {
    const podman = fakePodman(undefined, { buildCode: 125 })
    expect(await run(podman.deps)).toBe(1)
    expect(podman.err.join("\n")).toContain("agents sandbox build")
  })
})
