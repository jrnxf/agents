import { spawn } from "node:child_process"
import { createInterface } from "node:readline"

import { killGroup } from "../claude/process"
import { incoming, response } from "./schema"

import type { z } from "zod"

type Message = z.infer<typeof incoming>
type Pending = {
  method: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

export function startCodex(
  path: string,
  options: {
    cwd?: string
    /** Return false for a method the driver does not handle. */
    handle?: (message: Message) => boolean
    log?: (line: string) => void
  } = {},
) {
  // The detached leader owns this group. Never signal it after exit.
  const child = spawn(path, ["app-server"], {
    cwd: options.cwd,
    detached: true,
    stdio: ["pipe", "pipe", "ignore"],
  })
  const pending = new Map<number, Pending>()
  let next = 0
  let ended = false
  const exited = new Promise<void>((resolve) => {
    function finish() {
      ended = true
      for (const request of pending.values()) {
        request.reject(new Error("Codex exited."))
      }
      pending.clear()
      resolve()
    }
    child.once("exit", finish)
    child.once("error", finish)
  })

  function close() {
    if (!ended && child.pid !== undefined && child.pid > 1) killGroup(child.pid)
    return exited
  }
  child.stdin.on("error", close)
  const skipped = new Set<string>()
  function skip(kind: string) {
    if (skipped.has(kind)) return
    skipped.add(kind)
    const log = options.log ?? ((line: string) => console.warn(line))
    log(`runner: skipped Codex ${kind}`)
  }

  function receive(value: unknown) {
    const message = incoming.safeParse(value)
    if (message.success) {
      if (!options.handle?.(message.data)) skip(message.data.method)
      return
    }
    const answer = response.safeParse(value)
    if (!answer.success || typeof answer.data.id !== "number") {
      return skip("response")
    }
    const { id, result, error } = answer.data
    const request = pending.get(id)
    if (!request) return skip("response")
    pending.delete(id)
    if (error) {
      request.reject(
        new Error(`Codex ${request.method} failed (${error.code}).`),
      )
    } else if ("result" in answer.data) {
      request.resolve(result)
    } else {
      skip(request.method)
      request.reject(new Error("Invalid Codex response."))
    }
  }
  const lines = createInterface({ input: child.stdout })
  lines.on("error", close)
  lines.on("line", (line: string) => {
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      return skip("invalid JSON")
    }
    receive(value)
  })

  function write(message: unknown) {
    if (ended) throw new Error("Codex exited.")
    child.stdin.write(JSON.stringify(message) + "\n")
  }
  function request(method: string, params?: unknown) {
    return new Promise<unknown>((resolve, reject) => {
      const id = ++next
      write({ id, method, params })
      pending.set(id, { method, resolve, reject })
    })
  }
  async function read<T>(
    method: string,
    params: unknown,
    schema: z.ZodType<T>,
  ) {
    const parsed = schema.safeParse(await request(method, params))
    if (parsed.success) return parsed.data
    skip(method)
    throw new Error(`Invalid Codex ${method} response.`)
  }
  return {
    pid: child.pid,
    exited,
    close,
    request,
    read,
    notify: (method: string, params?: unknown) => write({ method, params }),
    reply: (id: string | number, result: unknown) => write({ id, result }),
  }
}
