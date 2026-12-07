// The uploads of the composer (interactive session spec 5.5 and 8). The
// browser shrinks a large image before the upload, checks the limits of one
// message, and sends the bytes to POST /api/attachments. The service checks
// every limit again: the composer is not the border.
import { attachmentLimits, formatBytes } from "@platform/attachments/limits"

import { ApiRequestError } from "./client"

import type {
  ApiAttachment,
  UploadAttachmentResponse,
} from "@platform/http/api-types"

/**
 * The limits of spec 8 that the composer checks before a send. They are the
 * numbers of the service, so the two never disagree.
 */
export const uploadLimits = {
  /** The long edge of an image after the shrink. */
  imageEdge: 2576,
  /** The JPEG quality of the second try of a shrink. */
  jpegQuality: 0.85,
  imageBytes: attachmentLimits.imageBytes,
  fileBytes: attachmentLimits.fileBytes,
  filesPerMessage: attachmentLimits.messageFiles,
  chatImages: attachmentLimits.chatImages,
  chatImageBytes: attachmentLimits.chatImageBytes,
  chatFileBytes: attachmentLimits.chatFileBytes,
} as const

/** A file as the limits see it. */
export type Sized = { kind: "image" | "file"; bytes: number }

/**
 * Why the next file cannot join the message, or null when it can. `message`
 * holds the files of the message so far. `chat` holds the files that the
 * chat sent, as far as the screen knows them: the service counts every run
 * of the chat, and names the limit when the screen did not see it.
 */
export function limitProblem(
  message: Sized[],
  chat: Sized[],
  next: Sized,
): string | null {
  if (message.length >= uploadLimits.filesPerMessage) {
    return `A message can hold ${uploadLimits.filesPerMessage} files at most.`
  }
  const all = [...chat, ...message, next]
  const images = all.filter((f) => f.kind === "image")
  const sum = (files: Sized[]) => files.reduce((n, f) => n + f.bytes, 0)
  if (next.kind === "image") {
    if (images.length > uploadLimits.chatImages) {
      return `A thread can hold ${uploadLimits.chatImages} images at most. Start a new run for more.`
    }
    if (sum(images) > uploadLimits.chatImageBytes) {
      return `A thread can hold ${sizeLabel(uploadLimits.chatImageBytes)} of images at most. Start a new run for more.`
    }
    return null
  }
  if (sum(all.filter((f) => f.kind === "file")) > uploadLimits.chatFileBytes) {
    return `A thread can hold ${sizeLabel(uploadLimits.chatFileBytes)} of files at most. Start a new run for more.`
  }
  return null
}

/** The image types that the model takes. The service reads the first bytes. */
const IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
])
/** The image types that the browser can draw and encode again. */
const SHRINK_TYPES = new Set(["image/png", "image/jpeg", "image/webp"])

/** An upload the composer refuses before it sends a byte. */
export class UploadRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = "UploadRefused"
  }
}

export function attachmentKind(type: string): "image" | "file" {
  return IMAGE_TYPES.has(type) ? "image" : "file"
}

/** "820 B", "14 KiB", "2.4 MiB": the units of the refusals of the service. */
export const sizeLabel = formatBytes

/**
 * The size to draw an image at, or null when it goes as it is. A PNG, JPEG
 * or WebP shrinks when its long edge is over 2576 px or its bytes are over
 * 5 MiB. A GIF never shrinks, as an animation would lose its frames.
 */
export function shrinkTarget(
  type: string,
  bytes: number,
  width: number,
  height: number,
): { width: number; height: number } | null {
  if (!SHRINK_TYPES.has(type)) return null
  const edge = Math.max(width, height)
  if (edge <= uploadLimits.imageEdge && bytes <= uploadLimits.imageBytes) {
    return null
  }
  const scale = Math.min(1, uploadLimits.imageEdge / edge)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

function encode(
  canvas: HTMLCanvasElement,
  type: string,
  quality?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob === null
          ? reject(new UploadRefused("The browser could not draw the image."))
          : resolve(blob),
      type,
      quality,
    ),
  )
}

function jpegName(name: string): string {
  const dot = name.lastIndexOf(".")
  return `${dot > 0 ? name.slice(0, dot) : name}.jpg`
}

/**
 * The bytes that the upload sends: the file as it is, or a large image drawn
 * again with a long edge of at most 2576 px, in the orientation of the
 * photo and in its own type. When that is still over 5 MiB, the image goes
 * as a JPEG at quality 0.85. Over 5 MiB after that, or a file over its
 * limit, is refused with the limit.
 */
export async function prepareUpload(
  file: File,
): Promise<{ blob: Blob; name: string; kind: "image" | "file" }> {
  const kind = attachmentKind(file.type)
  if (kind === "file") {
    if (file.size > uploadLimits.fileBytes) {
      throw new UploadRefused(
        `${file.name} is ${sizeLabel(file.size)}. A file can be ${sizeLabel(uploadLimits.fileBytes)} at most.`,
      )
    }
    return { blob: file, name: file.name, kind }
  }
  let bitmap: ImageBitmap | null = null
  if (SHRINK_TYPES.has(file.type)) {
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: "from-image" })
    } catch {
      // Bytes that the browser cannot draw go as they are. The service
      // reads their type and their size, and names what is wrong.
      bitmap = null
    }
  }
  const target =
    bitmap === null
      ? null
      : shrinkTarget(file.type, file.size, bitmap.width, bitmap.height)
  if (bitmap === null || target === null) {
    bitmap?.close()
    if (file.size > uploadLimits.imageBytes) {
      throw new UploadRefused(
        `${file.name} is ${sizeLabel(file.size)}. An image can be ${sizeLabel(uploadLimits.imageBytes)} at most.`,
      )
    }
    return { blob: file, name: file.name, kind }
  }
  const canvas = document.createElement("canvas")
  canvas.width = target.width
  canvas.height = target.height
  const context = canvas.getContext("2d")
  if (context === null) {
    bitmap.close()
    throw new UploadRefused("The browser could not draw the image.")
  }
  let blob: Blob
  let name = file.name
  try {
    context.imageSmoothingQuality = "high"
    context.drawImage(bitmap, 0, 0, target.width, target.height)
    blob = await encode(canvas, file.type)
    if (blob.size > uploadLimits.imageBytes) {
      // A JPEG has no transparency, so a clear pixel would turn black.
      context.globalCompositeOperation = "destination-over"
      context.fillStyle = "#fff"
      context.fillRect(0, 0, target.width, target.height)
      blob = await encode(canvas, "image/jpeg", uploadLimits.jpegQuality)
      if (file.type !== "image/jpeg") name = jpegName(file.name)
    }
  } finally {
    // A failed encode must not keep the decoded photo in memory.
    bitmap.close()
  }
  if (blob.size > uploadLimits.imageBytes) {
    throw new UploadRefused(
      `${file.name} is still ${sizeLabel(blob.size)} after the shrink. An image can be ${sizeLabel(uploadLimits.imageBytes)} at most.`,
    )
  }
  return { blob, name, kind }
}

function errorOf(xhr: XMLHttpRequest): ApiRequestError {
  try {
    const body = JSON.parse(xhr.responseText) as {
      error?: { code?: string; message?: string }
    }
    if (
      typeof body.error?.code === "string" &&
      typeof body.error.message === "string"
    ) {
      return new ApiRequestError(
        body.error.code as ApiRequestError["code"],
        body.error.message,
        xhr.status,
      )
    }
  } catch {
    // Not the error shape of the API: the line below names the status.
  }
  return new ApiRequestError(
    "internal",
    `The service answered ${xhr.status} with an unexpected body.`,
    xhr.status,
  )
}

/**
 * Sends the bytes of one file. XMLHttpRequest, not fetch, because only it
 * reports the progress of an upload. The browser sets the Content-Length
 * that the route needs.
 */
export function uploadAttachment(
  blob: Blob,
  name: string,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<ApiAttachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("POST", `/api/attachments?name=${encodeURIComponent(name)}`)
    xhr.withCredentials = true
    xhr.responseType = "text"
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.min(event.loaded / event.total, 0.99))
      }
    })
    xhr.addEventListener("load", () => {
      if (xhr.status !== 201) {
        reject(errorOf(xhr))
        return
      }
      try {
        const body = JSON.parse(xhr.responseText) as UploadAttachmentResponse
        onProgress(1)
        resolve(body.attachment)
      } catch {
        reject(
          new ApiRequestError(
            "internal",
            "The service answered with a body that is not JSON.",
            xhr.status,
          ),
        )
      }
    })
    xhr.addEventListener("error", () =>
      reject(
        new ApiRequestError(
          "network",
          "The service did not answer. Check the connection.",
          0,
        ),
      ),
    )
    xhr.addEventListener("abort", () =>
      reject(new DOMException("Aborted", "AbortError")),
    )
    signal.addEventListener("abort", () => xhr.abort(), { once: true })
    xhr.send(blob)
  })
}
