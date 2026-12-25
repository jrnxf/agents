// One run of a program with a hard time limit, for the watch of pull
// requests (`gh` and `git`). The program gets a process group of its own
// (`detached`: `setsid()`), and the limit kills the whole group. So a child
// of the program that keeps an output pipe open dies with it, and the call
// ends at the limit, not when the last child lets go of the pipe.
//
// With `tailBytes`, the run keeps only the end of each output, so a program
// that writes without end (a huge log) cannot fill the memory of the runner.

/**
 * The end of a run: its exit code and its output. `cut`: the run kept only
 * the last `tailBytes` of an output.
 */
export type LimitedRun = {
  code: number
  out: string
  err: string
  cut: boolean
}

/** The run was stopped by its abort signal. The group is killed. */
export class RunAborted extends Error {
  constructor() {
    super("The run was stopped.")
    this.name = "RunAborted"
  }
}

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
   * Text or bytes for the stdin of the program, as a body that is too long
   * for the command line. With none, stdin is closed.
   */
  input?: string | Uint8Array
  /**
   * Keep only the last bytes of stdout and of stderr, at most this many.
   * With none, the whole output.
   */
  tailBytes?: number
  /** Stops the run: it kills the group and throws `RunAborted`. */
  signal?: AbortSignal
  /**
   * Gets each chunk of stdout as it comes, in place of the run keeping it:
   * `out` is then empty and never cut.
   */
  onStdout?: (chunk: Uint8Array) => void
}

type Read = { text: string; cut: boolean }

/**
 * Reads a stream to its end, or until the reader is cancelled. With a
 * tail, it drops the oldest chunks past it, so it holds at most about the
 * tail and one chunk. With `onChunk`, it hands each chunk to it and keeps
 * none.
 */
async function readAll(
  stream: ReadableStream<Uint8Array>,
  cancels: (() => Promise<void>)[],
  tailBytes: number | undefined,
  onChunk?: (chunk: Uint8Array) => void,
): Promise<Read> {
  const reader = stream.getReader()
  cancels.push(() => reader.cancel())
  const chunks: Uint8Array[] = []
  let size = 0
  let cut = false
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (onChunk !== undefined) {
      onChunk(value)
      continue
    }
    chunks.push(value)
    size += value.length
    if (tailBytes === undefined) continue
    while (chunks.length > 1 && size - (chunks[0]?.length ?? 0) >= tailBytes) {
      size -= chunks.shift()?.length ?? 0
      cut = true
    }
  }
  let bytes = Buffer.concat(chunks)
  if (tailBytes !== undefined && bytes.length > tailBytes) {
    bytes = bytes.subarray(bytes.length - tailBytes)
    cut = true
  }
  return { text: new TextDecoder().decode(bytes), cut }
}

/**
 * Runs a program with its arguments as a list, with no shell. It throws
 * when the program cannot start, `TimeLimitReached` at the limit, and
 * `RunAborted` when the signal stops it.
 */
export async function runLimited(
  args: readonly string[],
  options: LimitedOptions,
): Promise<LimitedRun> {
  if (options.signal?.aborted === true) throw new RunAborted()
  const pipe = options.output === "pipe"
  const errPipe = pipe && (options.stderr ?? "pipe") === "pipe"
  const child = Bun.spawn([...args], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    detached: true,
    stdin:
      options.input === undefined
        ? "ignore"
        : typeof options.input === "string"
          ? new TextEncoder().encode(options.input)
          : options.input,
    stdout: pipe ? "pipe" : "ignore",
    stderr: errPipe ? "pipe" : "ignore",
    env: options.env,
  })
  const cancels: (() => Promise<void>)[] = []
  const { stdout, stderr } = child
  const none: Read = { text: "", cut: false }
  const done = Promise.all([
    typeof stdout === "object"
      ? readAll(stdout, cancels, options.tailBytes, options.onStdout)
      : none,
    typeof stderr === "object"
      ? readAll(stderr, cancels, options.tailBytes)
      : none,
    child.exited,
  ])
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<"limit">((resolve) => {
    timer = setTimeout(() => resolve("limit"), options.limitMs)
  })
  // The listener goes away with `listening`, when the run ends.
  const listening = new AbortController()
  const aborted = new Promise<"aborted">((resolve) => {
    options.signal?.addEventListener("abort", () => resolve("aborted"), {
      once: true,
      signal: listening.signal,
    })
  })
  const first = await Promise.race([done, limit, aborted])
  clearTimeout(timer)
  listening.abort()
  if (first === "limit" || first === "aborted") {
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {
      // The group ended already.
    }
    for (const cancel of cancels) void cancel().catch(() => undefined)
    done.catch(() => undefined)
    if (first === "aborted") throw new RunAborted()
    throw new TimeLimitReached(options.limitMs)
  }
  const [out, err, code] = first
  return { code, out: out.text, err: err.text, cut: out.cut || err.cut }
}
