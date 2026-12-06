// The content of a user message with attachments (interactive session spec
// 5.5). The images go as base64 blocks before the text block, and the text
// ends with one `Attached:` line for each file in the sandbox. The text block
// is always last: `claude` 2.1.332 takes a message as a skill call only when
// its last block is text that starts with `/` after white space. With an
// image after the `/` text, the skill does not start, and the model gets the
// text as plain text (tests/live/skills.live.ts).

import type { ImageBlock, MessageAttachments } from "./runner"

export type TextBlock = { type: "text"; text: string }

export type UserContent = (TextBlock | ImageBlock)[]

/** The text of a message and its `Attached:` lines. */
export function messageText(text: string, lines: readonly string[]): string {
  if (lines.length === 0) return text
  const attached = lines.join("\n")
  return text === "" ? attached : `${text}\n\n${attached}`
}

export function messageContent(
  text: string,
  attachments?: MessageAttachments,
): UserContent {
  const full = messageText(text, attachments?.lines ?? [])
  const images = attachments?.images ?? []
  if (images.length === 0) return [{ type: "text", text: full }]
  // The API refuses an empty text block. A resume can have no text.
  if (full === "") return images
  return [...images, { type: "text", text: full }]
}
