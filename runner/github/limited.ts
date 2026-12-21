// One run of a program with a hard time limit, for the watch of pull
// requests (`gh` and `git`). The program gets a process group of its own
// (`detached`: `setsid()`), and the limit kills the whole group. So a child
// of the program that keeps an output pipe open dies with it, and the call
// ends at the limit, not when the last child lets go of the pipe.

/** The end of a run: its exit code and its output. */
export type LimitedRun = { code: number; out: string; err: string }

/** The run passed its time limit. The group of the program is killed. */
export class TimeLimitReached extends Error {
  constructor(limitMs: number) {
    super(`The program took more than ${limitMs}ms.`)
    this.name = "TimeLimitReached"
  }
}

export type LimitedOptions = {
  limitMs: number
  cwd?: string
  env: Record<string, string | undefined>
  /** "ignore" sends the output nowhere: it is never read. */
  output: "pipe" | "ignore"
  /** The stderr of the program, when `output` is "pipe". */
  stderr?: "pipe" | "ignore"
  /**
   * Text for the stdin of the program, as a body that is too long for the
   * command line. With none, stdin is closed.
   */
  input?: string
}

/** Reads a stream to its end, or until the reader is cancelled. */
async function readAll(
  stream: ReadableStream<Uint8Array>,
  cancels: (() => Promise<void>)[],
): Promise<string> {
  const reader = stream.getReader()
  cancels.push(() => reader.cancel())
  const decoder = new TextDecoder()
  let text = ""
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

/**
 * Runs a program with its arguments as a list, with no shell. It throws
 * when the program cannot start, and `TimeLimitReached` at the limit.
 */
export async function runLimited(
  args: readonly string[],
  options: LimitedOptions,
): Promise<LimitedRun> {
  const pipe = options.output === "pipe"
  const errPipe = pipe && (options.stderr ?? "pipe") === "pipe"
  const child = Bun.spawn([...args], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    detached: true,
    stdin:
      options.input === undefined
        ? "ignore"
        : new TextEncoder().encode(options.input),
    stdout: pipe ? "pipe" : "ignore",
    stderr: errPipe ? "pipe" : "ignore",
    env: options.env,
  })
  const cancels: (() => Promise<void>)[] = []
  const { stdout, stderr } = child
  const done = Promise.all([
    typeof stdout === "object" ? readAll(stdout, cancels) : "",
    typeof stderr === "object" ? readAll(stderr, cancels) : "",
    child.exited,
  ])
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<"limit">((resolve) => {
    timer = setTimeout(() => resolve("limit"), options.limitMs)
  })
  const first = await Promise.race([done, limit])
  clearTimeout(timer)
  if (first === "limit") {
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {
      // The group ended already.
    }
    for (const cancel of cancels) void cancel().catch(() => undefined)
    done.catch(() => undefined)
    throw new TimeLimitReached(options.limitMs)
  }
  const [out, err, code] = first
  return { code, out, err }
}
