// chat.show: an agent with a workspace shows a file of its sandbox to the
// owner (interactive session spec, "chat.show"). The service reads the file
// with a size cap, finds its kind from the bytes, stores it as an attachment
// of the chat and records an event with its reference. The model gets one
// line back, never the bytes, so a shown image costs no context.

import { posix } from "node:path"
import { z } from "zod"

import { attachmentLimits, formatBytes } from "../attachments/limits"
import { defineTool, ToolError } from "../define"
import { SandboxError } from "../sandbox/types"
import { sandboxOf } from "./sandbox"

const NAME = "chat.show"
const WORK = "/work"

/** The longest caption, in characters. */
export const CAPTION_LENGTH = 200

const input = z.object({
  path: z.string().trim().min(1).describe(`The file to show, under ${WORK}.`),
  caption: z
    .string()
    .trim()
    .min(1)
    .max(CAPTION_LENGTH)
    .optional()
    .describe("One line that the owner reads under the file."),
})

export const chatShow = defineTool({
  name: NAME,
  description: `Show a file of the sandbox to the owner in the chat. An image (PNG, JPEG, GIF or WebP, from its bytes) shows inline with the caption, and any other file as a download. Only the owner sees it: you get one line back, not the file. An image can be at most ${formatBytes(attachmentLimits.imageBytes)}, another file at most ${formatBytes(attachmentLimits.fileBytes)}, and the files that a chat shows at most ${formatBytes(attachmentLimits.chatFileBytes)} in all.`,
  // The file goes only to the owner, in the console of the service.
  effect: "read",
  needsSandbox: true,
  input,
  handler: async ({ path, caption }, context) => {
    const sandbox = sandboxOf(NAME, context)
    const absolute = posix.resolve(WORK, path)
    if (!absolute.startsWith(`${WORK}/`)) {
      throw new ToolError(
        `${path} is outside ${WORK}. ${NAME} shows only a file under ${WORK}.`,
      )
    }
    const { chat } = sandbox
    if (chat === undefined) {
      throw new Error(`${NAME} needs the chat of the run, and it has none.`)
    }
    let bytes: Uint8Array | undefined
    try {
      bytes = await sandbox.readFile(absolute, attachmentLimits.fileBytes)
    } catch (error) {
      if (error instanceof SandboxError && error.code === "too_large") {
        throw new ToolError(
          `${absolute} was not shown: a file can be at most ${formatBytes(attachmentLimits.fileBytes)}, and an image at most ${formatBytes(attachmentLimits.imageBytes)}.`,
        )
      }
      throw error
    }
    if (bytes === undefined) {
      throw new ToolError(
        `${absolute} was not shown: no file is there, or it is a folder.`,
      )
    }
    const shown = await chat.show({
      name: absolute,
      bytes,
      toolUseId: context.toolCall.id,
      caption: caption ?? null,
    })
    return `Shown to the owner: ${shown.name} (${formatBytes(shown.bytes)})`
  },
})
