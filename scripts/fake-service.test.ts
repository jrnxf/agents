import { expect, spyOn, test } from "bun:test"

import { startFakeService } from "./fake-service"
import { SESSION_COOKIE } from "@/platform/http/guards"
import { fetchAs } from "@/tests/support/sign-in"

// Reads the event stream of a run until a frame of a step arrives. This is
// the signal that the run is live and has written its first events.
async function untilFirstStep(
  api: ReturnType<typeof fetchAs>,
  url: string,
  runId: string,
): Promise<void> {
  const response = await api(`${url}/api/runs/${runId}/events`)
  expect(response.status).toBe(200)
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let seen = ""
  try {
    while (!seen.includes("step.start")) {
      const { done, value } = await reader.read()
      if (done) throw new Error("The stream ended before the first step.")
      seen += decoder.decode(value)
    }
  } finally {
    await reader.cancel()
  }
}

test("stop ends a live run before it closes the pool", async () => {
  const delayMs = 60
  const service = await startFakeService({ recording: "echo-read", delayMs })
  const warn = spyOn(console, "warn").mockImplementation(() => {})
  const error = spyOn(console, "error").mockImplementation(() => {})
  const api = fetchAs({ cookie: `${SESSION_COOKIE}=${service.session}` })
  try {
    const response = await api(`${service.url}/api/runs`, {
      method: "POST",
      headers: { origin: service.url, "content-type": "application/json" },
      body: JSON.stringify({ agentId: "echo", input: "x" }),
    })
    expect(response.status).toBe(201)
    const { run } = (await response.json()) as { run: { id: string } }
    await untilFirstStep(api, service.url, run.id)
    await service.stop()
    // A run that still lives writes to the closed pool at its next message,
    // one delay later, and logs the failure.
    await Bun.sleep(delayMs * 3)
    expect([...warn.mock.calls, ...error.mock.calls]).toEqual([])
  } finally {
    warn.mockRestore()
    error.mockRestore()
  }
}, 30_000)
