// Bug: on a machine that the service does not trust, `agents runs watch`
// gets 401 because one kind of request (a read, a change or the event
// stream) leaves without the runs token.

import { afterAll, expect, test } from "bun:test"

import { createClient } from "./service-client"

const seen: (string | null)[] = []
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    seen.push(request.headers.get("authorization"))
    return Response.json({})
  },
})

afterAll(async () => {
  await server.stop(true)
})

test("each request carries the runs token, and none without one", async () => {
  const origin = `http://127.0.0.1:${server.port}`
  const token = "fedcba9876543210".repeat(4)
  const client = createClient(origin, token)
  await client.get("/api/runs")
  await client.send("POST", "/api/runs/1/cancel")
  await (await client.stream("/api/runs/1/events", 3)).body?.cancel()
  await createClient(origin).get("/api/runs")
  expect(seen).toEqual([
    `Bearer ${token}`,
    `Bearer ${token}`,
    `Bearer ${token}`,
    null,
  ])
})
