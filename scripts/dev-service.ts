// A service for the UI work. It plays recorded runs with the fake runner. No
// model runs and no real key is used. Stop it with Ctrl-C.
//
//   bun run build && bun scripts/dev-service.ts
//
// Optional variables change what a run of the `echo` agent plays:
//   LISTEN_PORT     the port (the default is 3000).
//   FAKE_RECORDING  a recording of tests/fixtures/sdk with the tools of that
//                   agent. `echo-read` (the default) is 2 steps, `notes-plan`
//                   is 12 steps, enough to fold the earlier ones.
//   FAKE_DELAY_MS   milliseconds between two messages (the default is 30).
//                   A larger value keeps a run live for longer.
//   FAKE_DELTA_DELAY_MS  the same for the text and thinking deltas only
//                   (the default is FAKE_DELAY_MS).
import { z } from "zod"

import { startFakeService } from "./fake-service"

const env = z
  .object({
    LISTEN_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    FAKE_RECORDING: z
      .string()
      .regex(/^[a-z0-9.-]+$/)
      .default("echo-read"),
    FAKE_DELAY_MS: z.coerce.number().int().min(0).max(60_000).default(30),
    FAKE_DELTA_DELAY_MS: z.coerce.number().int().min(0).max(60_000).optional(),
  })
  .parse(process.env)

const service = await startFakeService({
  port: env.LISTEN_PORT,
  recording: env.FAKE_RECORDING,
  delayMs: env.FAKE_DELAY_MS,
  deltaDelayMs: env.FAKE_DELTA_DELAY_MS,
})
console.log(`Service at ${service.url}`)

let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  await service.stop()
  process.exit(0)
}
process.on("SIGINT", () => void stop())
process.on("SIGTERM", () => void stop())
