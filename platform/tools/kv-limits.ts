// The limits of one key and one value of the store. They live here and
// nowhere else. This file has no import, so the web UI can use it too.
export const kvLimits = {
  keyChars: 200,
  /** The size of the JSON text of a value, in UTF-8 bytes. */
  valueBytes: 64 * 1024,
} as const
