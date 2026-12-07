import { spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync, rmSync, statSync } from "node:fs"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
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
  createDatabase: 10_000,
  // Less than 5s, the default timeout of the `afterAll` hook that stops.
  stop: 4_000,
}

/**
 * The timeout for a `beforeAll` hook that starts a cluster. It is longer than
 * all the steps of a start together, so a stuck step fails with its own message
 * before the hook times out.
 */
export const POSTGRES_START_TIMEOUT_MS =
  TIMEOUT_MS.initdb +
  TIMEOUT_MS.start +
  TIMEOUT_MS.ready +
  // The connection and the query each have this limit.
  2 * TIMEOUT_MS.createDatabase +
  // The sweep of an orphan, and the stop after a failed start.
  2 * TIMEOUT_MS.stop +
  5_000

export type TestPostgres = {
  /** URL of a fresh, empty database made for this cluster start. */
  url: string
  /** Makes one more empty database and returns its URL. */
  createDatabase: () => Promise<string>
  /**
   * Drops a database that createDatabase made, with the connections that are
   * still open to it. Safe to call twice.
   */
  dropDatabase: (url: string) => Promise<void>
  /** Stops the server and removes the data folder. Safe to call twice. */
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

// The settings trade durability for speed: the cluster lives for one test file.
const serverOptions = [
  "fsync=off",
  "synchronous_commit=off",
  "full_page_writes=off",
  "listen_addresses=127.0.0.1",
  "unix_socket_directories=",
  "max_connections=100",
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

const FOLDER_PREFIX = "agents-pg-"
const OWNER_FILE = "owner.pid"
const STARTING_GRACE_MS = 60_000
const OWNERLESS_MAX_AGE_MS = 60 * 60_000

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}

/**
 * Stops the server and removes the folder of each cluster whose owner process
 * is gone. A hard kill (SIGKILL) skips the `exit` handler and leaves such a
 * cluster behind.
 */
async function sweepOrphans(): Promise<void> {
  const root = tmpdir()
  let names: string[]
  try {
    names = (await readdir(root)).filter((n) => n.startsWith(FOLDER_PREFIX))
  } catch {
    return
  }
  for (const name of names) {
    const folder = join(root, name)
    try {
      const raw = await readFile(join(folder, OWNER_FILE), "utf8").catch(
        () => null,
      )
      const pid = raw === null ? Number.NaN : Number.parseInt(raw, 10)
      if (raw !== null && Number.isInteger(pid) && pid > 0) {
        if (processExists(pid)) continue
      } else {
        // No usable owner file: the cluster may still be starting.
        const age = Date.now() - statSync(folder).mtimeMs
        if (age < (raw === null ? OWNERLESS_MAX_AGE_MS : STARTING_GRACE_MS)) {
          continue
        }
      }
      try {
        run(
          "pg_ctl stop of an orphan",
          "pg_ctl",
          ["stop", "-m", "immediate", "-D", join(folder, "data")],
          TIMEOUT_MS.stop,
        )
      } catch (error) {
        // pg_ctl also fails when the server is gone, which is normal here.
        if ((error as StepError).timedOut) console.warn(error)
      }
      await rm(folder, { recursive: true, force: true })
      console.log(`swept orphaned test postgres ${name}`)
    } catch {
      // Another process may sweep the same folder at once.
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

/**
 * Starts a throwaway PostgreSQL cluster in a temp folder. Call `stop` in
 * `afterAll`. If a run is killed before that, the process `exit` handler stops
 * the server. After a hard kill (SIGKILL) a folder keeps an `owner.pid` file.
 * The next `startPostgres` call sees that the owner is gone, stops the server
 * and removes the folder, so nothing needs cleaning by hand.
 */
export async function startPostgres(): Promise<TestPostgres> {
  await sweepOrphans()
  const folder = await mkdtemp(join(tmpdir(), FOLDER_PREFIX))
  await writeFile(join(folder, OWNER_FILE), String(process.pid))
  const data = join(folder, "data")

  // Stops the server, if one runs, and removes the folder. It never throws:
  // an error here would hide the error that came first.
  const cleanUp = (mode: "fast" | "immediate") => {
    try {
      if (existsSync(join(data, "postmaster.pid"))) {
        run(
          "pg_ctl stop",
          "pg_ctl",
          ["stop", "-D", data, "-m", mode],
          TIMEOUT_MS.stop,
        )
      }
    } catch (error) {
      console.warn(error)
    }
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
    } catch (error) {
      console.warn(error)
    }
  }
  const stopSync = () => cleanUp("immediate")

  try {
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
    process.once("exit", stopSync)

    const adminUrl = `postgres://postgres@127.0.0.1:${port}/postgres`
    await waitUntilReady(adminUrl)

    const createDatabase = async () => {
      const name = `test_${randomBytes(8).toString("hex")}`
      const admin = new Client({
        connectionString: adminUrl,
        connectionTimeoutMillis: TIMEOUT_MS.createDatabase,
        query_timeout: TIMEOUT_MS.createDatabase,
      })
      try {
        await admin.connect()
        await admin.query(`CREATE DATABASE ${name}`)
      } catch (error) {
        throw new Error(
          `CREATE DATABASE failed (timeout ${TIMEOUT_MS.createDatabase}ms): ${(error as Error).message}`,
          { cause: error },
        )
      } finally {
        await admin.end()
      }
      return `postgres://postgres@127.0.0.1:${port}/${name}`
    }

    const dropDatabase = async (url: string) => {
      const parsed = new URL(url)
      const name = parsed.pathname.slice(1)
      if (parsed.port !== String(port) || !/^test_[0-9a-f]{16}$/.test(name)) {
        throw new Error(`${url} is not a test database of this cluster.`)
      }
      const admin = new Client({ connectionString: adminUrl })
      await admin.connect()
      try {
        // A closed pool can still hold a connection for a moment, so FORCE.
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      } finally {
        await admin.end()
      }
    }

    return {
      url: await createDatabase(),
      createDatabase,
      dropDatabase,
      stop: async () => {
        process.removeListener("exit", stopSync)
        cleanUp("fast")
      },
    }
  } catch (error) {
    process.removeListener("exit", stopSync)
    stopSync()
    throw error
  }
}
