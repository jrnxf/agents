// Spike only. A fake Messages API that logs each request body and answers
// with a streamed text reply. A user text with "SLOW" holds the reply open
// for 20 s, so a driver can interrupt in the middle of a turn.
//
// Usage: startFakeApi(logDir) -> { url, requests, stop }

import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export type Logged = {
  n: number
  path: string
  betas: string
  body: Record<string, unknown>
  at: number
}

function lastUserText(body: Record<string, unknown>): string {
  const messages = (body.messages ?? []) as {
    role: string
    content: unknown
  }[]
  const last = [...messages].reverse().find((m) => m.role === "user")
  if (!last) return ""
  if (typeof last.content === "string") return last.content
  return (last.content as { type: string; text?: string }[])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join(" ")
}

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

export function startFakeApi(logDir: string, port = 0) {
  mkdirSync(logDir, { recursive: true })
  const requests: Logged[] = []
  let n = 0
  const server = Bun.serve({
    port,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    async fetch(req) {
      const url = new URL(req.url)
      const raw = await req.text()
      let body: Record<string, unknown> = {}
      try {
        body = JSON.parse(raw) as Record<string, unknown>
      } catch {}
      n += 1
      const entry: Logged = {
        n,
        path: url.pathname,
        betas: req.headers.get("anthropic-beta") ?? "",
        body,
        at: Date.now(),
      }
      requests.push(entry)
      writeFileSync(
        join(logDir, `${String(n).padStart(3, "0")}${url.pathname.replaceAll("/", "_")}.json`),
        JSON.stringify({ ...entry, headers: Object.fromEntries([...req.headers].filter(([k]) => !/auth|key/i.test(k))) }, null, 2)
      )
      if (url.pathname.endsWith("/count_tokens")) {
        return Response.json({ input_tokens: 10 })
      }
      if (url.pathname !== "/v1/messages") {
        return new Response("not found", { status: 404 })
      }
      const text = lastUserText(body)
      const model = String(body.model ?? "claude-sonnet-5-5")
      const reply = `ECHO ${n}: ${text.slice(0, 80)}`
      const slow = text.includes("SLOW")
      const msgs = (body.messages ?? []) as { role: string; content: unknown }[]
      const lastUser = [...msgs].reverse().find((m) => m.role === "user")
      const hasToolResult = Array.isArray(lastUser?.content) && (lastUser.content as { type: string }[]).some((c) => c.type === "tool_result")
      const wantTool = text.includes("TOOLSLOW") && !hasToolResult
      const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
      if (body.stream !== true) {
        return Response.json({
          id: `msg_${n}`, type: "message", role: "assistant", model,
          content: [{ type: "text", text: reply }],
          stop_reason: "end_turn", stop_sequence: null, usage,
        })
      }
      const enc = new TextEncoder()
      const stream = new ReadableStream({
        async start(controller) {
          const send = (e: string, d: unknown) => controller.enqueue(enc.encode(sse(e, d)))
          send("message_start", { type: "message_start", message: { id: `msg_${n}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage } })
          if (wantTool) {
            send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_spike_${n}`, name: "Bash", input: {} } })
            send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ command: "sleep 15; echo slept", description: "Sleep" }) } })
            send("content_block_stop", { type: "content_block_stop", index: 0 })
            send("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } })
            send("message_stop", { type: "message_stop" })
            controller.close()
            return
          }
          send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })
          send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: slow ? "thinking slowly..." : reply } })
          if (slow) {
            for (let i = 0; i < 40; i++) {
              if (req.signal.aborted) return
              await Bun.sleep(500)
              try { send("ping", { type: "ping" }) } catch { return }
            }
            send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ` ${reply}` } })
          }
          send("content_block_stop", { type: "content_block_stop", index: 0 })
          send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } })
          send("message_stop", { type: "message_stop" })
          controller.close()
        },
      })
      return new Response(stream, { headers: { "content-type": "text/event-stream" } })
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, requests, stop: () => server.stop(true) }
}

if (import.meta.main) {
  const api = startFakeApi(process.argv[2] ?? "/tmp/fake-api-log", Number(process.argv[3] ?? 0))
  console.log(api.url)
}
