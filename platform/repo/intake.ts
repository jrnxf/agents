// The intake limits of a bundle from a workspace (M4 6.7). The sandbox makes
// the bundle, so its bytes are hostile input. The service checks its size and
// the object count in its pack header before git reads it, and git reads it
// with a memory and a processor limit.

import { ToolError } from "../define"

export const bundleLimits = {
  /** The largest bundle (M4 6.7, measured on the scratch test). */
  maxBytes: 16 * 1024 * 1024,
  /** The most objects in its pack. */
  maxObjects: 20_000,
  /** The memory of each git process that reads it, as systemd writes it. */
  gitMemory: "1G",
  /** The processor share of each git process that reads it. */
  gitCpuQuota: "100%",
} as const

const SIGNATURES = ["# v2 git bundle\n", "# v3 git bundle\n"]

// The header lines of a bundle are short: a capability, a prerequisite or a
// ref, each with a full object id. No data supports the value.
const MAX_HEADER_BYTES = 64 * 1024

function refuse(reason: string): never {
  throw new ToolError(
    `The service refused the bundle of the workspace: ${reason} Nothing was imported.`,
  )
}

/**
 * Checks the size, the format and the object count of a bundle, and throws a
 * ToolError when one is over its limit. It reads only the header, so it costs
 * no memory past the bytes that the service holds already.
 */
export function checkBundle(
  bytes: Uint8Array,
  limits: { maxBytes: number; maxObjects: number } = bundleLimits,
): void {
  if (bytes.byteLength > limits.maxBytes) {
    refuse(
      `it has ${bytes.byteLength} bytes, over the limit of ${limits.maxBytes}. Make the change smaller.`,
    )
  }
  const head = new TextDecoder("latin1").decode(
    bytes.subarray(0, MAX_HEADER_BYTES),
  )
  if (!SIGNATURES.some((signature) => head.startsWith(signature))) {
    refuse("it is not a git bundle of version 2 or 3.")
  }
  // The header ends at the first empty line. The pack comes next.
  const end = head.indexOf("\n\n")
  if (end === -1) refuse("its header has no end.")
  // A v3 bundle can name another object format. The approval keeps a SHA-1
  // id, so a SHA-256 repository fails here with a clear reason.
  const format = /^@object-format=(.*)$/m.exec(head.slice(0, end))?.[1]
  if (format !== undefined && format !== "sha1") {
    refuse(`it uses the object format ${format}, and pr.open takes only sha1.`)
  }
  const pack = end + 2
  if (bytes.byteLength < pack + 12) refuse("it has no pack.")
  const view = new DataView(bytes.buffer, bytes.byteOffset + pack, 12)
  // "PACK" from the bytes, as the header text can end before the pack.
  if (view.getUint32(0) !== 0x5041434b) refuse("it has no pack.")
  const version = view.getUint32(4)
  if (version !== 2 && version !== 3) {
    refuse(`its pack has the unknown version ${version}.`)
  }
  // index-pack reads exactly this count of objects, and fails on more.
  const objects = view.getUint32(8)
  if (objects > limits.maxObjects) {
    refuse(
      `its pack has ${objects} objects, over the limit of ${limits.maxObjects}. Make the change smaller.`,
    )
  }
}
