import { spawn, spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { rmSync, statSync } from "node:fs"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { Client } from "pg"

/**
 * The timeout for a `beforeAll` hook that starts a cluster. A start takes about
 * 1 s on an idle machine. Under a heavy load it takes more than 5 s, the
 * default timeout of a hook.
 */
export const POSTGRES_START_TIMEOUT_MS = 30_000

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

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, { encoding: "utf8", env })
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args[0] ?? ""} failed: ${result.stderr || result.error?.message}`
    )
  }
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
  const deadline = Date.now() + 15_000
  for (;;) {
    const client = new Client({ connectionString: url })
    try {
      await client.connect()
      await client.end()
      return
    } catch (error) {
      await client.end().catch(() => undefined)
      if (Date.now() > deadline) throw error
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
        () => null
      )
      const pid = raw === null ? NaN : Number.parseInt(raw, 10)
      if (raw !== null && Number.isInteger(pid) && pid > 0) {
        if (processExists(pid)) continue
      } else {
        // No usable owner file: the cluster may still be starting.
        const age = Date.now() - statSync(folder).mtimeMs
        if (age < (raw === null ? OWNERLESS_MAX_AGE_MS : STARTING_GRACE_MS)) {
          continue
        }
      }
      spawnSync(
        binary("pg_ctl"),
        ["stop", "-m", "immediate", "-D", join(folder, "data")],
        { stdio: "ignore", env }
      )
      await rm(folder, { recursive: true, force: true })
      console.log(`swept orphaned test postgres ${name}`)
    } catch {
      // Another process may sweep the same folder at once.
    }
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
  let running = false

  const stopSync = () => {
    if (running) {
      running = false
      spawnSync(binary("pg_ctl"), ["stop", "-D", data, "-m", "immediate"], {
        stdio: "ignore",
        env,
      })
    }
    rmSync(folder, { recursive: true, force: true })
  }

  try {
    run(binary("initdb"), [
      "-D",
      data,
      "-U",
      "postgres",
      "--auth=trust",
      "--no-sync",
      "--encoding=UTF8",
      "--locale=C",
    ])

    // A port can be taken between the check and the start, so retry.
    let port = 0
    for (let attempt = 0; ; attempt++) {
      port = await freePort()
      const server = spawn(
        binary("pg_ctl"),
        [
          "start",
          "-w",
          "-D",
          data,
          "-l",
          join(folder, "server.log"),
          "-o",
          [...serverOptions, `port=${port}`].map((o) => `-c "${o}"`).join(" "),
        ],
        { stdio: "ignore", env }
      )
      const code = await new Promise<number | null>((resolve) =>
        server.once("exit", resolve)
      )
      if (code === 0) break
      if (attempt >= 4) throw new Error("PostgreSQL did not start")
    }
    running = true
    process.once("exit", stopSync)

    const adminUrl = `postgres://postgres@127.0.0.1:${port}/postgres`
    await waitUntilReady(adminUrl)

    const createDatabase = async () => {
      const name = `test_${randomBytes(8).toString("hex")}`
      const admin = new Client({ connectionString: adminUrl })
      await admin.connect()
      try {
        await admin.query(`CREATE DATABASE ${name}`)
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
        if (running) {
          running = false
          spawnSync(binary("pg_ctl"), ["stop", "-D", data, "-m", "fast"], {
            stdio: "ignore",
            env,
          })
        }
        await rm(folder, { recursive: true, force: true })
      },
    }
  } catch (error) {
    stopSync()
    throw error
  }
}
