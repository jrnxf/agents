import { spawn, spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "pg"

/**
 * The longest time of each step. A step that takes longer is stuck. Measured on
 * 12 cores, idle and then at a load of 55 (the slowest run of about 180):
 *
 *   initdb            0.3s    12s
 *   pg_ctl start -w   0.1s    1.6s
 *   first connection  3ms     0.7s
 *   CREATE DATABASE   17ms    1.2s
 *   pg_ctl stop       0.1s    0.9s
 */
const TIMEOUT_MS = {
  initdb: 30_000,
  start: 15_000,
  ready: 10_000,
  // The connection and the query of a CREATE DATABASE each have this limit.
  create: 10_000,
  // The connection and the query of a DROP DATABASE each have this limit.
  // `stop` does not wait for its drops, so this is not bound by the 5s
  // default timeout of an `afterAll` hook.
  drop: 10_000,
  stop: 4_000,
}

/**
 * The timeout for a `beforeAll` hook that calls `startPostgres`. It is longer
 * than all the steps of a cluster start together, so a stuck step fails with
 * its own message before the hook times out.
 */
export const POSTGRES_START_TIMEOUT_MS =
  // The check of a cluster that runs already.
  TIMEOUT_MS.ready +
  TIMEOUT_MS.initdb +
  TIMEOUT_MS.start +
  TIMEOUT_MS.ready +
  2 * TIMEOUT_MS.create +
  // The stop after a failed start.
  TIMEOUT_MS.stop +
  5_000

export type TestPostgres = {
  /** URL of a fresh, empty database made for this test file. */
  url: string
  /** Makes one more empty database and returns its URL. */
  createDatabase: () => Promise<string>
  /**
   * Drops a database that createDatabase made, with the connections that are
   * still open to it. Safe to call twice.
   */
  dropDatabase: (url: string) => Promise<void>
  /**
   * Drops `url` and each database from `createDatabase` that is not dropped
   * yet. The cluster stays up for the next test file. Safe to call twice.
   * It returns at once and does not wait for the drops: they run one at a time
   * in the background, and the next `createDatabase` queues behind them.
   * Never throws: it warns about a database it cannot drop, which stays until
   * the cluster stops at the end of the run.
   */
  stop: () => Promise<void>
}

// PG_BIN lets a machine point at a Postgres 17 install that is not on PATH.
function binary(name: string): string {
  const dir = process.env.PG_BIN
  return dir ? join(dir, name) : name
}

/**
 * Whether this machine has the Postgres programs that `startPostgres` runs.
 * A host that uses a Postgres on another machine has none of them.
 */
export function hasPostgresPrograms(): boolean {
  return Bun.which(binary("initdb")) !== null
}

// Homebrew builds stop at start-up on macOS unless the locale is valid.
const env = { ...process.env, LC_ALL: "C.UTF-8" }

class StepError extends Error {
  constructor(
    message: string,
    readonly timedOut: boolean,
  ) {
    super(message)
  }
}

/** Runs one Postgres program, and kills it when it takes too long. */
function run(
  step: string,
  program: string,
  args: string[],
  timeoutMs: number,
): void {
  const result = spawnSync(binary(program), args, {
    encoding: "utf8",
    env,
    timeout: timeoutMs,
    // initdb catches SIGTERM and exits only when its current step ends. `bun
    // test` also sends this signal when a hook times out during the call.
    killSignal: "SIGKILL",
  })
  if (result.status === 0) return
  const error = result.error as NodeJS.ErrnoException | undefined
  const timedOut = error?.code === "ETIMEDOUT"
  const end = result.signal
    ? `signal ${result.signal}`
    : `exit status ${result.status ?? "none"}`
  const reason = timedOut ? "timed out" : error?.message
  // initdb names the step that it is in on stdout.
  const stdout = result.stdout?.trim().split("\n").slice(-5).join("\n")
  throw new StepError(
    [
      `${step} failed${reason ? `: ${reason}` : ""} (timeout ${timeoutMs}ms, ${end})`,
      `stderr: ${result.stderr?.trim() || "(empty)"}`,
      `last stdout: ${stdout || "(empty)"}`,
    ].join("\n"),
    timedOut,
  )
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

// The settings trade durability for speed: the cluster lives for one test run.
const serverOptions = [
  "fsync=off",
  "synchronous_commit=off",
  "full_page_writes=off",
  "listen_addresses=127.0.0.1",
  "unix_socket_directories=",
  "max_connections=100",
  "wal_level=minimal",
  "max_wal_senders=0",
  "min_wal_size=32MB",
  "max_wal_size=64MB",
]

async function waitUntilReady(url: string): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS.ready
  for (;;) {
    const client = new Client({
      connectionString: url,
      // A server that accepts and never answers would block with no limit.
      // The value 0 means no limit, so the least value is 1.
      connectionTimeoutMillis: Math.max(1, deadline - Date.now()),
    })
    try {
      await client.connect()
      await client.end()
      return
    } catch (error) {
      await client.end().catch(() => undefined)
      if (Date.now() >= deadline) {
        throw new Error(
          `PostgreSQL ready check failed (timeout ${TIMEOUT_MS.ready}ms): ${(error as Error).message}`,
          { cause: error },
        )
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
}

function logTail(file: string): string {
  try {
    return readFileSync(file, "utf8").trim().split("\n").slice(-10).join("\n")
  } catch {
    return "(none)"
  }
}

type Cluster = {
  createDatabase: () => Promise<string>
  dropDatabase: (url: string) => Promise<void>
}

type Shared = {
  cluster: Cluster
  port: number
  folder: string
}

// The folder of the cluster of this process. The pid in the name lets a test
// file that `bun test --isolate` loads with fresh modules find the cluster.
const FOLDER_PREFIX = `agents-pg-${process.pid}-`
// Holds the port, once the server runs.
const PORT_FILE = "port"

// Waits until the process with the pid `$1` is gone, then stops the server and
// removes the folder. The other arguments are pg_ctl, the data folder and the
// cluster folder. The subshell runs in the background, so the reaper outlives
// the `sh` that starts it: `bun test --isolate` kills the children of a test
// file and closes its pipes when the file ends.
const REAPER_SCRIPT = `(
  while kill -0 "$1" 2>/dev/null; do sleep 1; done
  "$2" stop -D "$3" -m immediate -t 10
  rm -rf "$4"
) </dev/null >/dev/null 2>&1 &`

/**
 * Starts the process that stops the cluster when this process ends. `bun test`
 * fires no `exit` event, and a signal or a hard kill (SIGKILL) skips any
 * handler, so the reaper watches the pid. It runs in a session of its own, so
 * the Ctrl-C that ends the test run does not reach it.
 */
async function startReaper(data: string, folder: string): Promise<void> {
  const args = [String(process.pid), binary("pg_ctl"), data, folder]
  const starter = spawn("sh", ["-c", REAPER_SCRIPT, "reaper", ...args], {
    detached: true,
    env,
    stdio: "ignore",
  })
  let code: number | null
  try {
    ;[code] = (await once(starter, "exit")) as [number | null]
  } catch (error) {
    code = null
    console.warn(error)
  }
  if (code !== 0) {
    throw new Error(
      `The start of the reaper of the test cluster failed (exit ${code ?? "none"}).`,
    )
  }
}

/**
 * Stops the server, if one runs, and removes the folder. It never throws: an
 * error here would hide the error that came first.
 */
function cleanUpSync(folder: string): void {
  const data = join(folder, "data")
  try {
    if (existsSync(join(data, "postmaster.pid"))) {
      run(
        "pg_ctl stop",
        "pg_ctl",
        ["stop", "-D", data, "-m", "immediate"],
        TIMEOUT_MS.stop,
      )
    }
  } catch (error) {
    // A server that crashed leaves its pid file, and the stop then fails.
    if ((error as StepError).timedOut) console.warn(error)
  }
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
  } catch (error) {
    console.warn(error)
  }
}

/**
 * Runs one task after the earlier ones end. A test file that makes many
 * databases (the budget tests make 44) would else send all its DROP DATABASE
 * statements at once. Each one forces a checkpoint, so the server works
 * through them in line, and the client gives up while the work is still in
 * the line. The next file then waits for its CREATE DATABASE behind the rest
 * of the line and times out.
 */
function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task)
    tail = result.catch(() => undefined)
    return result
  }
}

/** The databases of the server at `port`. */
function clusterAt(port: number): Cluster {
  const adminUrl = `postgres://postgres@127.0.0.1:${port}/postgres`
  const inLine = serialQueue()
  const admin = (step: string, query: string, timeoutMs: number) =>
    inLine(() => adminNow(step, query, timeoutMs))
  const adminNow = async (step: string, query: string, timeoutMs: number) => {
    const client = new Client({
      connectionString: adminUrl,
      connectionTimeoutMillis: timeoutMs,
      query_timeout: timeoutMs,
    })
    try {
      await client.connect()
      await client.query(query)
    } catch (error) {
      throw new Error(
        `${step} failed (timeout ${timeoutMs}ms): ${(error as Error).message}`,
        { cause: error },
      )
    } finally {
      await client.end().catch(() => undefined)
    }
  }

  return {
    createDatabase: async () => {
      const name = `test_${randomBytes(8).toString("hex")}`
      await admin(
        "CREATE DATABASE",
        `CREATE DATABASE ${name}`,
        TIMEOUT_MS.create,
      )
      return `postgres://postgres@127.0.0.1:${port}/${name}`
    },
    dropDatabase: async (url) => {
      const parsed = new URL(url)
      const name = parsed.pathname.slice(1)
      if (parsed.port !== String(port) || !/^test_[0-9a-f]{16}$/.test(name)) {
        throw new Error(`${url} is not a test database of this cluster.`)
      }
      // A closed pool can still hold a connection for a moment, so FORCE.
      await admin(
        "DROP DATABASE",
        `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`,
        TIMEOUT_MS.drop,
      )
    },
  }
}

/**
 * Finds a running cluster of this process that a module instance of an
 * earlier test file started.
 */
async function findCluster(): Promise<Shared | undefined> {
  const root = tmpdir()
  const names = await readdir(root).catch(() => [] as string[])
  for (const name of names.filter((n) => n.startsWith(FOLDER_PREFIX))) {
    const raw = await readFile(join(root, name, PORT_FILE), "utf8").catch(
      () => "",
    )
    const port = Number.parseInt(raw, 10)
    if (Number.isInteger(port) && (await answers(port))) {
      return { cluster: clusterAt(port), port, folder: join(root, name) }
    }
  }
  return undefined
}

/** Whether a server answers at `port`. A server that is gone refuses at once. */
async function answers(port: number): Promise<boolean> {
  const client = new Client({
    connectionString: `postgres://postgres@127.0.0.1:${port}/postgres`,
    connectionTimeoutMillis: TIMEOUT_MS.ready,
  })
  try {
    await client.connect()
    return true
  } catch {
    return false
  } finally {
    await client.end().catch(() => undefined)
  }
}

/**
 * Starts a throwaway PostgreSQL cluster in a temp folder. It runs until this
 * process ends, and then its reaper stops the server and removes the folder.
 */
async function startCluster(): Promise<Shared> {
  const folder = await mkdtemp(join(tmpdir(), FOLDER_PREFIX))
  const data = join(folder, "data")
  try {
    await startReaper(data, folder)
    run(
      "initdb",
      "initdb",
      [
        "-D",
        data,
        "-U",
        "postgres",
        "--auth=trust",
        "--no-sync",
        "--encoding=UTF8",
        "--locale=C",
      ],
      TIMEOUT_MS.initdb,
    )

    // A port can be taken between the check and the start, so retry.
    let port = 0
    for (let attempt = 0; ; attempt++) {
      port = await freePort()
      try {
        run(
          "pg_ctl start",
          "pg_ctl",
          [
            "start",
            "-w",
            "-D",
            data,
            "-l",
            join(folder, "server.log"),
            "-o",
            [...serverOptions, `port=${port}`]
              .map((o) => `-c "${o}"`)
              .join(" "),
          ],
          TIMEOUT_MS.start,
        )
        break
      } catch (error) {
        const failure = error as StepError
        // A stuck start is not a taken port, so it gets no second try.
        if (!failure.timedOut && attempt < 4) continue
        failure.message += `\nserver log: ${logTail(join(folder, "server.log"))}`
        throw failure
      }
    }

    await waitUntilReady(`postgres://postgres@127.0.0.1:${port}/postgres`)
    await writeFile(join(folder, PORT_FILE), String(port))
    return { cluster: clusterAt(port), port, folder }
  } catch (error) {
    cleanUpSync(folder)
    throw error
  }
}

// The cluster of this process. A failed start stays failed, so the next test
// file fails at once and does not wait for the same stuck step again.
let shared: Promise<Shared> | undefined

/**
 * Gives a test file its own empty database. The first call of a process
 * starts a throwaway PostgreSQL cluster, and each later call reuses it, so a
 * whole `bun test` run holds one cluster and not one for each file. The
 * cluster stops and its folder goes when the process ends, also on Ctrl-C or a
 * kill. Call `stop` in `afterAll`: it drops the databases of this file.
 */
export async function startPostgres(): Promise<TestPostgres> {
  shared ??= findCluster().then((found) => found ?? startCluster())
  let current = await shared
  // A server that died (a crash, the OOM killer) would fail every later file.
  if (!(await answers(current.port))) {
    cleanUpSync(current.folder)
    shared = startCluster()
    current = await shared
  }
  const { cluster } = current
  const made = new Set<string>()

  const createDatabase = async () => {
    const url = await cluster.createDatabase()
    made.add(url)
    return url
  }
  const dropDatabase = async (url: string) => {
    await cluster.dropDatabase(url)
    made.delete(url)
  }

  return {
    url: await createDatabase(),
    createDatabase,
    dropDatabase,
    stop: async () => {
      for (const url of made) {
        dropDatabase(url).catch((error: unknown) => {
          console.warn(`Could not drop the test database ${url}:`, error)
        })
      }
    },
  }
}
