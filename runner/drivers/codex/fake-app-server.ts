// One JSON line per expected client message. A step can send server requests
// or notifications, leave a request open, answer it, or exit mid-request.
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"

type Step = ({ method: string } | { reply: unknown }) & {
  send?: unknown[]
  result?: unknown
  error?: { code: number; message: string }
  exit?: boolean
}

export function makeFakeCodex(folder: string, steps: Step[]): string {
  const script = join(folder, "script.jsonl")
  writeFileSync(script, steps.map((step) => JSON.stringify(step)).join("\n"))
  const path = join(folder, "codex")
  const args = [process.execPath, import.meta.path, script].map((s) =>
    JSON.stringify(s),
  )
  writeFileSync(path, `#!/bin/sh\nexec ${args.join(" ")} "$@"\n`, {
    mode: 0o755,
  })
  return path
}

if (import.meta.main) {
  const script = process.argv[2]
  if (!script || process.argv[3] !== "app-server") process.exit(2)
  const steps = readFileSync(script, "utf8").split("\n")
  for await (const line of console) {
    if (!line) continue
    const message = JSON.parse(line) as { id?: number; method?: string }
    const { id, method } = message
    const next = steps.shift()
    if (!next) process.exit(2)
    const step = JSON.parse(next) as Step
    if ("reply" in step) {
      if (!isDeepStrictEqual(message, step.reply)) process.exit(2)
    } else if (method !== step.method) process.exit(2)
    for (const message of step.send ?? []) console.log(JSON.stringify(message))
    if (step.exit) process.exit(0)
    if ("result" in step || step.error) {
      console.log(
        JSON.stringify({ id, result: step.result, error: step.error }),
      )
    }
  }
}
