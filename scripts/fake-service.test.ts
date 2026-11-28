import { expect, test } from "bun:test"

import { startFakeService } from "./fake-service"

test("stop ends a live run before it closes the pool", async () => {
  const service = await startFakeService({
    recording: "echo-read",
    delayMs: 60,
  })
  const lines: string[] = []
  const warn = console.warn
  const error = console.error
  console.warn = (...args: unknown[]) => void lines.push(args.join(" "))
  console.error = (...args: unknown[]) => void lines.push(args.join(" "))
  try {
    const response = await fetch(`${service.url}/api/runs`, {
      method: "POST",
      headers: { origin: service.url, "content-type": "application/json" },
      body: JSON.stringify({ agentId: "echo", input: "x" }),
    })
    expect(response.status).toBe(201)
    // Let the run start and write its first events.
    await Bun.sleep(400)
    await service.stop()
    // A run that still lives writes to the closed pool and logs the failure.
    await Bun.sleep(500)
  } finally {
    console.warn = warn
    console.error = error
  }
  expect(lines).toEqual([])
}, 30_000)
