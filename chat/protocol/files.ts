// The files of a thread on the runner and on the hub (hub copy spec 5.10).
// A file has the lowercase hex SHA-256 of its bytes as its id. An entry
// or a command names a file by that id, never by a path, and keeps the
// reference, never the bytes. The runner store and the hub keep the same
// limits.

/** One mebibyte, the unit of the limits. */
const MIB = 1024 * 1024

/**
 * The limits of one file of a thread: the runner store (runner spec 5.9)
 * and the hub copy (hub copy spec 5.10). They follow T3 Code.
 */
export const fileLimits = {
  /** One image. */
  imageBytes: 10 * MIB,
  /** One other file. */
  fileBytes: 50 * MIB,
} as const

const FILE_ID = /^[0-9a-f]{64}$/

/** Whether `value` is the id of a file: 64 lowercase hex characters. */
export function isFileId(value: unknown): value is string {
  return typeof value === "string" && FILE_ID.test(value)
}

/** A file that a value names: its id, and its name when a reference gives one. */
export type NamedFile = { id: string; name: string | null }

/**
 * The files that `value` names, in the order in which they come, each once.
 * `value` is an entry, an event or a command, as JSON. Three shapes name a
 * file:
 *
 * - An attachment reference: `{ id, kind: "image" | "file", bytes }`, with
 *   its `name`. A message, a steer, a draft and `chat.show` hold these.
 * - The `file` of a cut string (`Cut`).
 * - The `attachment` of the page of a page note.
 *
 * The walk reads the shapes, not the types of the events, so an event type
 * that a later version adds names its files with no change here. A string
 * that only looks like an id names no file unless it sits in one of these
 * places.
 */
export function namedFileRefs(value: unknown): NamedFile[] {
  const found = new Map<string, NamedFile>()
  const add = (id: string, name: unknown) => {
    const known = found.get(id)
    if (known === undefined) {
      found.set(id, { id, name: typeof name === "string" ? name : null })
    } else if (known.name === null && typeof name === "string") {
      known.name = name
    }
  }
  // A stack, not a recursion: a deep value must not end the stack.
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const next = stack.pop()
    if (typeof next !== "object" || next === null) continue
    const children = Array.isArray(next)
      ? next
      : Object.values(next as Record<string, unknown>)
    if (!Array.isArray(next)) {
      const object = next as Record<string, unknown>
      if (
        isFileId(object.id) &&
        (object.kind === "image" || object.kind === "file") &&
        typeof object.bytes === "number"
      ) {
        add(object.id, object.name)
      }
      if (isFileId(object.file)) add(object.file, null)
      if (isFileId(object.attachment)) add(object.attachment, null)
    }
    // Reversed, so the stack gives the children in their order.
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push(children[index])
    }
  }
  return [...found.values()]
}

/** The ids of the files that `value` names (`namedFileRefs`). */
export function namedFiles(value: unknown): string[] {
  return namedFileRefs(value).map((file) => file.id)
}
