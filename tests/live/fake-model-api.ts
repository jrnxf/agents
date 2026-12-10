// A fake Messages API for the live tests that need the real `claude` but no
// real model (interactive session spec 3.1). It keeps each request body and
// answers with a streamed reply, so a test can read what `claude` sent.
//
// The reply depends on the text of the last user message:
// - "TOOLSLOW": a Bash call of `sleep 15; echo slept`, so a test can act
//   while a tool runs. The turn after the tool result gets a text reply.
// - "SLOW": a text reply that the API holds open for 20 s.
// - A text that names "StructuredOutput", when the request offers that tool
//   and the fake has a `structuredOutput`: a call of that tool with it, also
//   next to a tool result. This is the ask of `claude` after a text answer
//   to a JSON schema prompt.
// - Anything else: the text "ECHO <n>: <the text>", at once.
//
// Port of spikes/interactive-session/fake-api.ts of the branch
// spike/interactive-session. The fake takes any key and any token.

export type FakeRequest = {
  /** 1 for the first request. */
  n: number
  path: string
  body: Record<string, unknown>
  /** Date.now() when the request came. */
  at: number
}

export type FakeModelApi = {
  url: string
  requests: FakeRequest[]
  /** The requests to /v1/messages, in order. */
  messages(): FakeRequest[]
  stop(): Promise<void>
}

type Message = { role: string; content: unknown }
type Block = { type: string; text?: string }

function messagesOf(body: Record<string, unknown>): Message[] {
  return Array.isArray(body.messages) ? (body.messages as Message[]) : []
}

function blocksOf(message: Message | undefined): Block[] {
  if (message === undefined) return []
  if (typeof message.content === "string") {
    return [{ type: "text", text: message.content }]
  }
  return Array.isArray(message.content) ? (message.content as Block[]) : []
}

/** The text blocks of a user message, joined with a space. */
export function userText(message: Message | undefined): string {
  return blocksOf(message)
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join(" ")
}

/** The newest user message of a request. */
export function lastUser(body: Record<string, unknown>): Message | undefined {
  return messagesOf(body).findLast((message) => message.role === "user")
}

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

const usage = {
  input_tokens: 10,
  output_tokens: 5,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
}

export type FakeModelApiOptions = {
  /** The input of a StructuredOutput call, as described above. */
  structuredOutput?: Record<string, unknown>
}

function offersTool(body: Record<string, unknown>, name: string): boolean {
  return (
    Array.isArray(body.tools) &&
    body.tools.some(
      (tool) =>
        typeof tool === "object" &&
        tool !== null &&
        (tool as { name?: unknown }).name === name,
    )
  )
}

export function startFakeModelApi(
  options: FakeModelApiOptions = {},
): FakeModelApi {
  const requests: FakeRequest[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    async fetch(request) {
      const url = new URL(request.url)
      let body: Record<string, unknown> = {}
      try {
        body = (await request.json()) as Record<string, unknown>
      } catch {
        // A request with no JSON body is kept with an empty body.
      }
      const n = requests.length + 1
      requests.push({ n, path: url.pathname, body, at: Date.now() })
      if (url.pathname.endsWith("/count_tokens")) {
        return Response.json({ input_tokens: 10 })
      }
      if (url.pathname !== "/v1/messages") {
        return new Response("not found", { status: 404 })
      }
      const user = lastUser(body)
      const text = userText(user)
      const model = String(body.model ?? "claude-sonnet-5-5")
      const reply = `ECHO ${n}: ${text.slice(0, 200)}`
      const answered = blocksOf(user).some(
        (block) => block.type === "tool_result",
      )
      const structured =
        options.structuredOutput !== undefined &&
        text.includes("StructuredOutput") &&
        offersTool(body, "StructuredOutput")
          ? options.structuredOutput
          : undefined
      const toolCall =
        structured === undefined
          ? text.includes("TOOLSLOW") && !answered
            ? {
                name: "Bash",
                input: {
                  command: "sleep 15; echo slept",
                  description: "Sleep",
                },
              }
            : undefined
          : { name: "StructuredOutput", input: structured }
      const slow = text.includes("SLOW") && !text.includes("TOOLSLOW")
      const start = {
        type: "message_start",
        message: {
          id: `msg_${n}`,
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage,
        },
      }
      if (body.stream !== true) {
        return Response.json({
          ...start.message,
          content: [{ type: "text", text: reply }],
          stop_reason: "end_turn",
        })
      }
      const encoder = new TextEncoder()
      const stream = new ReadableStream({
        async start(controller) {
          const send = (event: string, data: unknown) =>
            controller.enqueue(encoder.encode(sse(event, data)))
          const end = (stopReason: string) => {
            send("content_block_stop", { type: "content_block_stop", index: 0 })
            send("message_delta", {
              type: "message_delta",
              delta: { stop_reason: stopReason, stop_sequence: null },
              usage: { output_tokens: 5 },
            })
            send("message_stop", { type: "message_stop" })
            controller.close()
          }
          send("message_start", start)
          if (toolCall !== undefined) {
            send("content_block_start", {
              type: "content_block_start",
              index: 0,
              content_block: {
                type: "tool_use",
                id: `toolu_fake_${n}`,
                name: toolCall.name,
                input: {},
              },
            })
            send("content_block_delta", {
              type: "content_block_delta",
              index: 0,
              delta: {
                type: "input_json_delta",
                partial_json: JSON.stringify(toolCall.input),
              },
            })
            end("tool_use")
            return
          }
          send("content_block_start", {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          })
          send("content_block_delta", {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: slow ? "Slowly. " : reply },
          })
          if (slow) {
            for (let tick = 0; tick < 40; tick++) {
              if (request.signal.aborted) return
              await Bun.sleep(500)
              try {
                send("ping", { type: "ping" })
              } catch {
                return
              }
            }
            send("content_block_delta", {
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: reply },
            })
          }
          end("end_turn")
        },
      })
      return new Response(stream, {
        headers: { "content-type": "text/event-stream" },
      })
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    messages: () => requests.filter((one) => one.path === "/v1/messages"),
    stop: () => server.stop(true),
  }
}
