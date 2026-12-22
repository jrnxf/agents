// The prompt of a query in streaming input mode: a queue of user messages
// that stays open until the driver closes it. The SDK reads it as an async
// iterable, and the Claude Code process exits when it ends.
//
// The content of each user message with files (runner spec 5.9): an image
// that fits the API goes as a base64 block before the text, and each other
// file as an `Attached:` line with the path of its copy. A PDF goes by its
// path too (the reversible pick of the second round, item 2): the Read tool
// reads the pages that the agent needs.

import {
  formatBytes,
  messageContent,
  type ImageBlock,
  type UserContent,
} from "@jrnxf/agents/chat/server"

import type {
  SDKMessage,
  SDKUserMessageReplay,
} from "@anthropic-ai/claude-agent-sdk"

import type { DriverDraft, DriverFile } from "../../queue/types"

/** Claude Code took this user message into a turn. */
export function isReadBack(
  message: SDKMessage,
): message is SDKUserMessageReplay {
  return (
    message.type === "user" &&
    "isReplay" in message &&
    message.isReplay === true
  )
}

export type Input<T> = {
  push(item: T): boolean
  close(): void
  readonly open: boolean
  readonly iterable: AsyncIterable<T>
}

export function makeInput<T>(): Input<T> {
  const items: T[] = []
  let open = true
  let wake: (() => void) | null = null

  async function* read(): AsyncGenerator<T> {
    while (true) {
      const item = items.shift()
      if (item !== undefined) {
        yield item
        continue
      }
      if (!open) return
      await new Promise<void>((resolve) => (wake = resolve))
    }
  }

  const notify = () => {
    const resolve = wake
    wake = null
    resolve?.()
  }

  return {
    push(item) {
      if (!open) return false
      items.push(item)
      notify()
      return true
    },
    close() {
      open = false
      notify()
    },
    get open() {
      return open
    },
    iterable: { [Symbol.asyncIterator]: read },
  }
}

const MIB = 1024 * 1024

/**
 * What goes to the API as an image block (Claude API docs, "Vision"). Each
 * other image goes as a path line, so a turn never fails on its size.
 */
export const imageBlockLimits = {
  /** One image, as the host takes it (`platform/attachments/limits.ts`). */
  bytes: 5 * MIB,
  /** Each side of one image. */
  pixels: 8000,
  /** Over 20 images in one request, the API takes at most 2,000 px a side. */
  blocks: 20,
  /**
   * The images of one message: about 21.3 MiB of base64, under the 32 MB
   * of one request of the Messages API, as the host keeps a chat.
   */
  messageBytes: 16 * MIB,
} as const

type ImageMediaType = ImageBlock["source"]["media_type"]

const imageMediaTypes: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] satisfies ImageMediaType[]

function isImageMediaType(value: string | undefined): value is ImageMediaType {
  return value !== undefined && imageMediaTypes.includes(value)
}

/**
 * The line of a file that the agent reads from its path. The path goes as
 * a JSON string: a space, as in `Application Support`, stays in one path,
 * and a quote in a name cannot end it.
 */
export function attachedLine(file: DriverFile): string {
  return `Attached: ${file.name} (${formatBytes(file.bytes)}) at ${JSON.stringify(file.path)}`
}

/** Whether a file can go as an image block, from its row. */
function fitsBlock(file: DriverFile): file is DriverFile & {
  mediaType: ImageMediaType
} {
  return (
    file.kind === "image" &&
    isImageMediaType(file.mediaType) &&
    file.bytes <= imageBlockLimits.bytes &&
    (file.width ?? 0) <= imageBlockLimits.pixels &&
    (file.height ?? 0) <= imageBlockLimits.pixels
  )
}

/**
 * The content of a user message. A message with no files keeps its text as
 * it is. Each file needs its copy: a draft whose files have none throws, so
 * the log never shows a file that the agent did not get.
 */
export async function userContent(
  message: DriverDraft,
): Promise<string | UserContent> {
  const refs = message.attachments ?? []
  if (refs.length === 0) return message.text
  const files = message.files ?? []
  if (
    files.length !== refs.length ||
    files.some((file, index) => file.id !== refs[index]?.id)
  ) {
    throw new Error("The files of the message have no copies.")
  }
  const images: ImageBlock[] = []
  const lines: string[] = []
  let imageBytes = 0
  for (const file of files) {
    if (
      fitsBlock(file) &&
      images.length < imageBlockLimits.blocks &&
      imageBytes + file.bytes <= imageBlockLimits.messageBytes
    ) {
      const bytes = await file.read()
      // The bytes count, not the row: a stored file of another size than
      // its row goes by its path.
      if (bytes !== null && bytes.byteLength === file.bytes) {
        imageBytes += bytes.byteLength
        images.push({
          type: "image",
          source: {
            type: "base64",
            media_type: file.mediaType,
            data: Buffer.from(bytes).toString("base64"),
          },
        })
        continue
      }
    }
    lines.push(attachedLine(file))
  }
  return messageContent(message.text, { images, lines })
}
