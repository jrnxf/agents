// The limits of the attachments of the runner (runner spec 5.9 and the
// owner's picks of 2026-12-21, item 2). The host has limits of its own
// (platform/attachments/limits.ts). These follow T3 Code.

/** One mebibyte, the unit of each limit. */
export const MIB = 1024 * 1024

export const attachmentLimits = {
  /** One image. */
  imageBytes: 10 * MIB,
  /** One other file. */
  fileBytes: 50 * MIB,
  /** The references of one message. */
  messageFiles: 100,
  /** The bytes of one message, from the sizes of the rows. */
  messageBytes: 80 * MIB,
  /** The longest name, in characters, as the host checks. */
  nameLength: 255,
  /** An upload that no owner holds goes this long after its last upload. */
  unsentMs: 24 * 60 * 60 * 1000,
  /** The time between two sweeps. */
  sweepMs: 60 * 60 * 1000,
} as const

/**
 * Whether a name from the app may name a file: 1 to 255 characters, no
 * `/`, no control character (`\p{Cc}`, which covers NUL and a line break)
 * and no leading `.`. The name never names a file on the Mac: the bytes
 * live under their hash. The UI shows the name, and a line break in it
 * would look like a second line.
 */
export function nameIsValid(name: string): boolean {
  const length = [...name].length
  return (
    length >= 1 &&
    length <= attachmentLimits.nameLength &&
    !name.includes("/") &&
    !name.startsWith(".") &&
    !/\p{Cc}/u.test(name)
  )
}
