// What an upload is, from its bytes only (interactive session spec 4.3). The
// name and the content type from the browser never decide it. An image is a
// PNG, a JPEG, a GIF or a WebP whose header gives its size: the formats of
// the Messages API. Every other file, an SVG among them, is a file.

export type ImageType = "image/png" | "image/jpeg" | "image/gif" | "image/webp"

export type Sniffed =
  | { kind: "image"; mediaType: ImageType; width: number; height: number }
  | { kind: "file" }

/** The bytes that tell the type of an image. */
export const MAGIC_BYTES = 12

/**
 * The type of an image from its first bytes, or null for another file. The
 * route reads only these bytes before it checks the limit of the kind.
 */
export function imageTypeOf(head: Uint8Array): ImageType | null {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png"
  }
  if (startsWith(head, [0xff, 0xd8, 0xff])) return "image/jpeg"
  if (ascii(head, 0, 6) === "GIF87a" || ascii(head, 0, 6) === "GIF89a") {
    return "image/gif"
  }
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 4) === "WEBP") {
    return "image/webp"
  }
  return null
}

/**
 * The kind of a whole upload. A file with the first bytes of an image whose
 * header does not give a size is a file: the API would refuse it.
 */
export function sniff(bytes: Uint8Array): Sniffed {
  const mediaType = imageTypeOf(bytes)
  if (mediaType === null) return { kind: "file" }
  const size = sizeOf(mediaType, bytes)
  if (size === null || size.width < 1 || size.height < 1) {
    return { kind: "file" }
  }
  return { kind: "image", mediaType, ...size }
}

type Size = { width: number; height: number }

function sizeOf(type: ImageType, bytes: Uint8Array): Size | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const has = (end: number) => end <= bytes.byteLength
  switch (type) {
    case "image/png":
      // The first chunk is IHDR: the width and the height, big-endian.
      if (!has(24) || ascii(bytes, 12, 4) !== "IHDR") return null
      return { width: view.getUint32(16), height: view.getUint32(20) }
    case "image/gif":
      if (!has(10)) return null
      return {
        width: view.getUint16(6, true),
        height: view.getUint16(8, true),
      }
    case "image/webp":
      return webpSize(bytes, view)
    case "image/jpeg":
      return jpegSize(bytes, view)
  }
}

function webpSize(bytes: Uint8Array, view: DataView): Size | null {
  const chunk = ascii(bytes, 12, 4)
  if (chunk === "VP8 ") {
    // A lossy frame: the start code, then 14 bits for each side.
    if (bytes.byteLength < 30) return null
    if (!startsWith(bytes.subarray(23), [0x9d, 0x01, 0x2a])) return null
    return {
      width: view.getUint16(26, true) & 0x3fff,
      height: view.getUint16(28, true) & 0x3fff,
    }
  }
  if (chunk === "VP8L") {
    // A lossless frame: the signature, then 14 bits for each side, less one.
    if (bytes.byteLength < 25 || bytes[20] !== 0x2f) return null
    const bits = view.getUint32(21, true)
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >>> 14) & 0x3fff) + 1,
    }
  }
  if (chunk === "VP8X") {
    // The extended format: the canvas, 24 bits for each side, less one.
    if (bytes.byteLength < 30) return null
    return { width: uint24(bytes, 24) + 1, height: uint24(bytes, 27) + 1 }
  }
  return null
}

// The size is in the first start-of-frame segment. Large EXIF segments can
// come before it, so the walk follows the segment lengths.
function jpegSize(bytes: Uint8Array, view: DataView): Size | null {
  let at = 2
  while (at + 4 <= bytes.byteLength) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1] ?? 0
    // A fill byte, or a marker with no length.
    if (marker === 0xff) {
      at += 1
      continue
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2
      continue
    }
    // The start of the scan or the end of the image: no frame came first.
    if (marker === 0xda || marker === 0xd9) return null
    const length = view.getUint16(at + 2)
    if (length < 2) return null
    const isFrame =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    if (isFrame) {
      if (at + 9 > bytes.byteLength) return null
      return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) }
    }
    at += 2 + length
  }
  return null
}

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) return false
  return prefix.every((byte, index) => bytes[index] === byte)
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  if (start + length > bytes.byteLength) return ""
  return String.fromCharCode(...bytes.subarray(start, start + length))
}

function uint24(bytes: Uint8Array, at: number): number {
  return (
    (bytes[at] ?? 0) |
    ((bytes[at + 1] ?? 0) << 8) |
    ((bytes[at + 2] ?? 0) << 16)
  )
}
