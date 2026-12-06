// The limits of the attachments (interactive session spec 8). The composer
// checks the same limits first, and the service checks them again: the
// composer is not the border.

const MIB = 1024 * 1024

export const attachmentLimits = {
  /** One image. The API takes about 7.5 MB of bytes for each image. */
  imageBytes: 5 * MIB,
  /** The images of a chat, over all its runs. */
  chatImages: 10,
  /** The image bytes of a chat: 16 MiB is about 21.3 MiB of base64. */
  chatImageBytes: 16 * MIB,
  /** The API limit on each side of an image. */
  imagePixels: 8000,
  /** One other file. */
  fileBytes: 25 * MIB,
  /** The other files of a chat, over all its runs. */
  chatFileBytes: 100 * MIB,
  /** The unsent uploads and the uploads in flight. */
  pendingBytes: 1024 * MIB,
  /** The files of one message. */
  messageFiles: 5,
  /** An upload that no send named goes this long after `unsent_since`. */
  unsentMs: 24 * 60 * 60 * 1000,
  /** The longest name from the browser. */
  nameLength: 255,
} as const

/**
 * The cap of the server on a request body: a file of 25 MiB and its headers.
 * Every other route keeps its own cap inside.
 */
export const MAX_UPLOAD_REQUEST_BYTES = 26 * MIB

/** A size for a line of the model or a message of the API: 12 KiB, 3.4 MiB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < MIB) return `${round(bytes / 1024)} KiB`
  if (bytes < 1024 * MIB) return `${round(bytes / MIB)} MiB`
  return `${round(bytes / (1024 * MIB))} GiB`
}

function round(value: number): string {
  if (Number.isInteger(value) || value >= 10) return String(Math.round(value))
  return value.toFixed(1)
}
