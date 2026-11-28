import { spawn, spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { rmSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { Client } from "pg"

export type TestPostgres = {
  /** URL of a fresh, empty database made for this cluster start. */
  url: string
  /** Makes one more empty database and returns its URL. */
  createDatabase: () => Promise<string>
  /** Stops the server and removes the data folder. Safe to call twice. */
  stop: () => Promise<void>
}

// PG_BIN lets a machine point at a Postgres 17 install that is not on PATH.
function binary(name: string): string {
  const dir = process.env.PG_BIN
  return dir ? join(dir, name) : name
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

/**
 * Starts a throwaway PostgreSQL cluster in a temp folder. Call `stop` in
 * `afterAll`. If a run is killed before that, the process `exit` handler stops
 * the server. After a hard kill (SIGKILL), find a leftover with
 * `pgrep -fl "postgres.*agents-pg-"`, stop it with `pg_ctl stop -m immediate -D
 * <folder>` and delete the folder.
 */
export async function startPostgres(): Promise<TestPostgres> {
  const folder = await mkdtemp(join(tmpdir(), "agents-pg-"))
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

    return {
      url: await createDatabase(),
      createDatabase,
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
