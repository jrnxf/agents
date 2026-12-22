// The messages of an SSE body (the HTML event stream format), read from a
// `fetch` answer. The shared core reads no stream with `EventSource`
// (desktop shell rule 5): a `fetch` sends the headers of the protocol and
// reads the status and the body of a refusal.

export type SseMessage = { event: string; id: string | null; data: string }

/** The value of a field line: the text after the colon, less one space. */
function valueOf(line: string, colon: number): string {
  const value = line.slice(colon + 1)
  return value.startsWith(" ") ? value.slice(1) : value
}

/** One message from its lines, or null for a message with no data. */
function messageOf(block: string): SseMessage | null {
  let event = "message"
  let id: string | null = null
  const data: string[] = []
  for (const line of block.split("\n")) {
    if (line === "" || line.startsWith(":")) continue
    const colon = line.indexOf(":")
    const field = colon === -1 ? line : line.slice(0, colon)
    const value = colon === -1 ? "" : valueOf(line, colon)
    if (field === "event") event = value
    else if (field === "id") id = value
    else if (field === "data") data.push(value)
  }
  return data.length === 0 ? null : { event, id, data: data.join("\n") }
}

/** Each message of an SSE body, in its order. A cut last message is dropped. */
export async function* sseMessages(
  body: NonNullable<Response["body"]>,
): AsyncGenerator<SseMessage> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ""
  try {
    for (;;) {
      const chunk = await reader.read()
      // CRLF, a lone CR and LF each end a line (the SSE standard). A CR at
      // the end of a chunk waits for the next one: an LF there makes one
      // CRLF. At the end of the body, it is a line end.
      buffer += chunk.done ? "" : chunk.value
      const held = !chunk.done && buffer.endsWith("\r") ? "\r" : ""
      buffer = buffer
        .slice(0, buffer.length - held.length)
        .replaceAll("\r\n", "\n")
        .replaceAll("\r", "\n")
      for (;;) {
        const cut = buffer.indexOf("\n\n")
        if (cut === -1) break
        const message = messageOf(buffer.slice(0, cut))
        buffer = buffer.slice(cut + 2)
        if (message !== null) yield message
      }
      if (chunk.done) return
      buffer += held
    }
  } finally {
    // The reader holds the lock of the body, so the cancel goes through it.
    await reader.cancel().catch(() => undefined)
  }
}
