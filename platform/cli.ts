#!/usr/bin/env bun
// The `agents` command. An installer runs it in their own project, which holds
// the agent files in ./agents. This repository holds no agents, so `start`
// and `check` fail here. Run them in a project such as examples/starter.
//
// The agents come from the working folder. Every file of the app itself
// (the migrations, the built UI, the sandbox image files, the recordings of
// `dev`) resolves from the place of its module, never from the working folder.
//
// Each command imports its module when it runs, so `agents --help` loads
// nothing, and `start` does not load the fake service.

import { existsSync } from "node:fs"
import { resolve } from "node:path"

import type { Agent } from "./define"

const usage = `Usage: agents <command>

Commands:
  start                  Run the service with the agents of ./agents
  check                  Load the agents of ./agents and print their ids
  migrate                Apply the database migrations
  store list|get|set     Read or write the store of an agent
  runs <command>         Start, read and control the runs of the service that runs now
  tickets propose|list   Propose a ticket list, or show the ticket lists
  model-picks [--days N] Show the router's picks per model, of the last 30 days by default
  reset [--all] [--yes]  Delete the run history, or every table with --all
  sandbox ensure         Build the sandbox image and pull the proxy image when they are stale
  sandbox build [flags]  Build the sandbox image agents-sandbox:2. Flags go to podman build
  dev                    Play recorded runs with the fake service. No key is needed`

/** The agents folder of a working folder. */
function agentsDirOf(cwd: string): string {
  return resolve(cwd, "agents")
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function start(): Promise<void> {
  const { startService, stopOnSignals } = await import("./main")
  const service = await startService({
    env: process.env,
    agentsDir: agentsDirOf(process.cwd()),
  })
  console.log(`Service at ${service.url}`)
  stopOnSignals(service)
}

// Loads the agents as `start` does, with no database and no key, so a
// project can check its agent files in CI.
async function check(): Promise<number> {
  const { loadRegistry } = await import("./registry")
  const dir = agentsDirOf(process.cwd())
  const entries = (await loadRegistry(dir)).list()
  if (entries.length === 0) {
    console.log(`No agents in ${dir}`)
    return 0
  }
  for (const entry of entries) {
    console.log(
      entry.kind === "placeholder" ? `${entry.id} (placeholder)` : entry.id,
    )
  }
  return 0
}

async function migrateCommand(): Promise<number> {
  const { loadConfig } = await import("./config")
  const { migrate } = await import("./db/migrate")
  const { databaseUrl } = loadConfig(process.env)
  const applied = await migrate(databaseUrl)
  console.log(
    applied.length > 0
      ? `Applied: ${applied.join(", ")}`
      : "No migrations to apply",
  )
  return 0
}

async function store(args: readonly string[]): Promise<number> {
  const { loadConfig } = await import("./config")
  const { loadRegistry } = await import("./registry")
  const { createDb } = await import("./db/pool")
  const { runStoreCommand } = await import("./db/store-cli")
  const { databaseUrl } = loadConfig(process.env)
  const registry = await loadRegistry(agentsDirOf(process.cwd()))
  const db = createDb(databaseUrl)
  try {
    const result = await runStoreCommand(args, { db, registry })
    const write = result.code === 0 ? console.log : console.error
    write(result.output)
    return result.code
  } finally {
    await db.close()
  }
}

// The run commands call the service over HTTP, so they need no database and
// no agents folder. They also import no npm package: a machine that is not the
// service host runs them from a copy of the source with no node_modules.
// AGENTS_URL names the service on such a machine. With none, the command calls
// the service of LISTEN_HOST and LISTEN_PORT. A wildcard listen address is not
// an address to call.
async function runs(args: readonly string[]): Promise<number> {
  const { runRunsCommand } = await import("./runs/cli")
  const env = process.env
  let url = env.AGENTS_URL ?? ""
  if (url === "") {
    const listenHost = env.LISTEN_HOST || "127.0.0.1"
    const port = Number(env.LISTEN_PORT || 3000)
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      console.error(`LISTEN_PORT is not a port: ${env.LISTEN_PORT}`)
      return 1
    }
    const wildcard = ["0.0.0.0", "::", "[::]"].includes(listenHost)
    const name = wildcard ? "127.0.0.1" : listenHost
    const host =
      name.includes(":") && !name.startsWith("[") ? `[${name}]` : name
    url = `http://${host}:${port}`
  }
  // A machine that the service does not trust sends the runs token. It comes
  // from a file, so the value is never on a command line or in a shell
  // history.
  let token: string | undefined
  const tokenFile = env.AGENTS_RUNS_TOKEN_FILE ?? ""
  if (tokenFile !== "") {
    try {
      token = (await Bun.file(tokenFile).text()).trim()
    } catch {
      console.error(
        `AGENTS_RUNS_TOKEN_FILE names a file that cannot be read: ${tokenFile}`,
      )
      return 1
    }
    if (token === "") {
      console.error(`AGENTS_RUNS_TOKEN_FILE names an empty file: ${tokenFile}`)
      return 1
    }
  }
  return runRunsCommand(args, {
    url,
    token,
    out: console.log,
    err: console.error,
  })
}

function logError(line: string): void {
  console.error(line)
}

async function tickets(args: readonly string[]): Promise<number> {
  const { loadConfig } = await import("./config")
  const { loadRegistry } = await import("./registry")
  const { createDb } = await import("./db/pool")
  const { createGitHubGraphQL } = await import("./github/app")
  const { createGitHubTicketReader } = await import("./tickets/github")
  const { createWebPushChannel } = await import("./notify/web-push")
  const { runTicketsCommand } = await import("./tickets/cli")
  const { createModelPicker } = await import("./model-pick/router")
  const { createSdkRouterCall } = await import("./model-pick/sdk-call")
  const config = loadConfig(process.env)
  const registry = await loadRegistry(agentsDirOf(process.cwd()))
  const db = createDb(config.databaseUrl)
  try {
    const result = await runTicketsCommand(args, {
      db,
      registry,
      pickModel: createModelPicker({
        db,
        log: logError,
        call: createSdkRouterCall({
          dataDir: resolve(config.dataDir),
          credentials: { planToken: config.planToken, apiKey: config.apiKey },
          sourceEnv: process.env,
        }),
      }),
      reader:
        config.githubApp &&
        createGitHubTicketReader(createGitHubGraphQL(config.githubApp)),
      channel:
        config.push &&
        createWebPushChannel({
          db,
          vapid: config.push,
          origin: config.publicOrigin,
          log: logError,
        }),
      log: logError,
    })
    const write = result.code === 0 ? console.log : console.error
    write(result.output)
    return result.code
  } finally {
    await db.close()
  }
}

async function modelPicks(args: readonly string[]): Promise<number> {
  const { loadConfig } = await import("./config")
  const { createDb } = await import("./db/pool")
  const { runModelPicksCommand } = await import("./model-pick/report")
  const { databaseUrl } = loadConfig(process.env)
  const db = createDb(databaseUrl)
  try {
    const result = await runModelPicksCommand(args, { db })
    const write = result.code === 0 ? console.log : console.error
    write(result.output)
    return result.code
  } finally {
    await db.close()
  }
}

async function reset(args: readonly string[]): Promise<number> {
  const { loadConfig } = await import("./config")
  const { createDb } = await import("./db/pool")
  const { runReset } = await import("./db/reset")
  const { databaseUrl } = loadConfig(process.env)
  const db = createDb(databaseUrl)
  try {
    const result = await runReset(args, { db, databaseUrl })
    const write = result.code === 0 ? console.log : console.error
    write(result.output)
    return result.code
  } finally {
    await db.close()
  }
}

async function sandboxBuild(flags: readonly string[]): Promise<number> {
  const { buildSandboxImage } = await import("./sandbox/podman-image")
  return buildSandboxImage(flags)
}

async function sandboxEnsure(): Promise<number> {
  const { ensureSandbox, podmanEnsureDeps } =
    await import("./sandbox/podman-ensure")
  const { loadRegistry } = await import("./registry")
  const { defaultImage } = await import("./define/agent")
  // The custom images of the agents go stale with the sandbox image. A
  // folder with no agents folder, such as this package, has none.
  const dir = agentsDirOf(process.cwd())
  let agents: readonly Agent[] = []
  if (existsSync(dir)) {
    try {
      agents = (await loadRegistry(dir)).agents()
    } catch (error) {
      console.error(
        `The load of the agents failed: ${error instanceof Error ? error.message : String(error)}. Run it by hand: agents check`,
      )
      return 1
    }
  }
  const customImages = agents.flatMap((agent) =>
    agent.workspace === undefined || agent.workspace.image === defaultImage
      ? []
      : [agent.workspace.image],
  )
  return ensureSandbox(podmanEnsureDeps(), { customImages })
}

// The fake service of the UI work. Optional variables change what a run of
// the `echo` fixture agent plays:
//   LISTEN_PORT     the port (the default is 3000).
//   FAKE_RECORDING  a recording of tests/fixtures/sdk with the tools of that
//                   agent. `echo-read` (the default) is 2 steps, `notes-plan`
//                   is 12 steps, enough to fold the earlier ones.
//   FAKE_DELAY_MS   milliseconds between two messages (the default is 30).
//                   A larger value keeps a run live for longer.
//   FAKE_DELTA_DELAY_MS  the same for the text and thinking deltas only
//                   (the default is FAKE_DELAY_MS).
async function dev(): Promise<void> {
  const { z } = await import("zod")
  const { startFakeService } = await import("../scripts/fake-service")
  const env = z
    .object({
      LISTEN_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
      FAKE_RECORDING: z
        .string()
        .regex(/^[a-z0-9.-]+$/)
        .default("echo-read"),
      FAKE_DELAY_MS: z.coerce.number().int().min(0).max(60_000).default(30),
      FAKE_DELTA_DELAY_MS: z.coerce
        .number()
        .int()
        .min(0)
        .max(60_000)
        .optional(),
    })
    .parse(process.env)
  // The signal handlers come first. A stop that arrives while the service
  // starts waits for the start, then stops it, so the exit code stays 0.
  let stopping = false
  type FakeService = Awaited<ReturnType<typeof startFakeService>>
  const state: { service?: FakeService } = {}
  const stopAndExit = async (service: FakeService) => {
    await service.stop()
    process.exit(0)
  }
  const stop = () => {
    if (stopping) return
    stopping = true
    if (state.service) void stopAndExit(state.service)
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
  const started = await startFakeService({
    port: env.LISTEN_PORT,
    recording: env.FAKE_RECORDING,
    delayMs: env.FAKE_DELAY_MS,
    deltaDelayMs: env.FAKE_DELTA_DELAY_MS,
  })
  state.service = started
  if (stopping) return stopAndExit(started)
  console.log(`Service at ${started.url}`)
}

/**
 * Runs one command. Returns the exit code, or null for a command that keeps
 * serving until a signal stops it.
 */
async function runCommand(args: readonly string[]): Promise<number | null> {
  const [command, ...rest] = args
  const none = rest.length === 0
  if (command === "--help" || command === "-h" || command === "help") {
    console.log(usage)
    return 0
  }
  if (command === "start" && none) return start().then(() => null)
  if (command === "check" && none) return check()
  if (command === "migrate" && none) return migrateCommand()
  if (command === "store") return store(rest)
  if (command === "runs") return runs(rest)
  if (command === "model-picks") return modelPicks(rest)
  if (command === "tickets") return tickets(rest)
  if (command === "reset") return reset(rest)
  if (command === "sandbox" && rest[0] === "ensure" && rest.length === 1) {
    return sandboxEnsure()
  }
  if (command === "sandbox" && rest[0] === "build") {
    return sandboxBuild(rest.slice(1))
  }
  if (command === "dev" && none) return dev().then(() => null)
  console.error(usage)
  return 1
}

if (import.meta.main) {
  try {
    const code = await runCommand(process.argv.slice(2))
    if (code !== null) process.exitCode = code
  } catch (error) {
    console.error(message(error))
    process.exit(1)
  }
}
