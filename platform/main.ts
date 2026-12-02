// The service (spec 4, 5.5). It applies the migrations, loads the agents of
// `agents/`, takes the queue lock, recovers the runs that the last process
// left in `running`, and then serves the API and the UI. From the start, the
// sweeper removes what runs left in Podman (M4 6.6).
//
//   bun run build && bun run start
//
// SIGTERM and SIGINT are the stop for a deploy: the queue stops, the live
// streams die at once and their runs stay in `running`, and the next start
// resumes them from the store. A kill with no stop goes the same way, as
// recover() reads only the store.

import { join, resolve } from "node:path"
import type { query } from "@anthropic-ai/claude-agent-sdk"

import { loadConfig, type Env } from "./config"
import { migrate } from "./db/migrate"
import { createDb, type Db } from "./db/pool"
import { startServer, type HttpServer } from "./http/server"
import { startMachineSampler, type MachineSampler } from "./machine/health"
import { startNotifier, type Notifier } from "./notify/notifier"
import { createWebPushChannel } from "./notify/web-push"
import { loadRegistry } from "./registry"
import {
  createExecutor,
  type Executor,
  type RecoverReport,
} from "./runs/executor"
import { createSdkRunner } from "./runtime/sdk-runner"
import { createMirrors } from "./repo/mirror"
import { createEgress, createPodmanSandbox } from "./sandbox"
import { startSweeper, type Sweeper } from "./sandbox/sweeper"
import { PostgresSessionStore } from "./runtime/session-store"
import { startTriggers, type Triggers } from "./triggers/queue"

export type ServiceOptions = {
  /** The env of the service. platform/config.ts names the variables. */
  env: Env
  /** The folder of the agent files. */
  agentsDir: string
  /** The built UI. The default is web/dist. */
  staticDir?: string
  /**
   * The query function of the SDK. Only a live test passes one: on a
   * machine with no setup token, it takes the credential out of the env.
   */
  query?: typeof query
  /** The claude binary. The tests pass a fake. */
  executable?: string
  log?: (line: string) => void
}

export type Service = {
  readonly url: string
  /** The runs that the start recovered, for the log and the tests. */
  readonly recovered: readonly string[]
  /**
   * The stop for a deploy. It resolves when the live runs let go and the
   * connections are closed. Returns the runs that stay in `running`.
   */
  stop(): Promise<string[]>
}

/**
 * How long a stop may take before the process exits anyway. A stop kills
 * each child at once and the SDK sends SIGTERM 2 s after that, so a stop
 * takes about 2 to 3 s (the SDK runner tests measure it). The bound is 10 s:
 * room for the database writes of the last events, and far under the 90 s
 * that systemd waits before its SIGKILL. An exit at the bound loses no run,
 * as the runs are in `running` and the next start recovers them.
 */
export const stopBoundMs = 10_000

export async function startService(options: ServiceOptions): Promise<Service> {
  const log = options.log ?? ((line: string) => console.warn(line))
  const config = loadConfig(options.env)
  await migrate(config.databaseUrl)
  const registry = await loadRegistry(options.agentsDir)
  const db = createDb(config.databaseUrl)
  let executor: Executor | undefined
  let triggers: Triggers | undefined
  let server: HttpServer | undefined
  let sampler: MachineSampler | undefined
  let notifier: Notifier | undefined
  let sweeper: Sweeper | undefined
  try {
    // Podman starts only for an agent with a workspace (M4 6.2). The proxy
    // folders must outlive a reboot, so they sit in the data dir.
    const sandbox = createPodmanSandbox({ instance: config.sandbox.instance })
    const egress = createEgress({
      dir: join(resolve(config.dataDir), "egress"),
      instance: config.sandbox.instance,
    })
    executor = createExecutor({
      db,
      registry,
      liveRunLimit: config.liveRunLimit,
      log,
      sandbox,
      egress,
      mirrors: createMirrors({
        dir: join(resolve(config.dataDir), "mirrors"),
        log,
      }),
      sandboxLimits: config.sandbox,
      budget: {
        planCeiling: config.planCeiling,
        agentPlanUsdPerWeek: config.agentPlanUsdPerWeek,
        apiCreditMonthlyUsd: config.apiCreditMonthlyUsd,
      },
      runner: createSdkRunner({
        sessionStore: new PostgresSessionStore(db),
        // The work dirs must not move with the cwd: the store key derives
        // from the cwd of each agent.
        dataDir: resolve(config.dataDir),
        credentials: { planToken: config.planToken, apiKey: config.apiKey },
        sourceEnv: options.env,
        query: options.query,
        executable: options.executable,
      }),
    })
    // The notifications of spec 5.12. The notifier listens before the
    // triggers and the recovery start, so a recovered run that fails or asks
    // an approval at once sends its push. With no VAPID keys push is off.
    if (config.push !== undefined) {
      notifier = startNotifier({
        source: executor,
        channel: createWebPushChannel({ db, vapid: config.push, log }),
        log,
      })
    }
    // The lock comes before the recovery: a second process must not resume
    // the runs that the first one runs. The recovery comes before the first
    // slot: a due slot must not take the live slot of a recovered run.
    const live = executor
    const recovery: { report?: RecoverReport } = {}
    triggers = await startTriggers({
      databaseUrl: config.databaseUrl,
      db,
      registry,
      executor,
      log,
      beforeSlots: async () => {
        recovery.report = await live.recover()
      },
    })
    const report = recovery.report
    if (report === undefined) throw new Error("The recovery did not run.")
    if (report.recovered.length > 0) {
      log(`Recovering ${report.recovered.length} run(s) that were running.`)
    }
    // After the lock and the recovery: a second process must not remove the
    // sandboxes of the first one.
    sweeper = startSweeper({
      db,
      sandbox,
      egress,
      keepDays: config.sandbox.keepDays,
      hasWorkspaceAgent: () =>
        registry.agents().some((agent) => agent.workspace !== undefined),
      log,
    })
    const version = await readVersion()
    sampler = startMachineSampler({
      db,
      dataDir: config.dataDir,
      liveRunLimit: config.liveRunLimit,
      version,
      log,
    })
    server = startServer({
      config,
      deps: { registry, db, executor, sandbox, version },
      staticDir: options.staticDir,
    })
    return serviceOf({
      db,
      executor,
      triggers,
      server,
      sampler,
      notifier,
      sweeper,
      recovered: report.recovered,
    })
  } catch (error) {
    notifier?.stop()
    await sweeper?.stop().catch(() => undefined)
    await sampler?.stop().catch(() => undefined)
    await triggers?.stop().catch(() => undefined)
    await executor?.suspend().catch(() => undefined)
    await server?.stop().catch(() => undefined)
    await db.close().catch(() => undefined)
    throw error
  }
}

// The version field of the package.json of the app, or null when it has none.
// The path is relative to this file, not to the working folder: in the project
// of an installer, the working folder holds the package.json of that project.
async function readVersion(): Promise<string | null> {
  try {
    const pkg: unknown = await Bun.file(
      resolve(import.meta.dir, "../package.json")
    ).json()
    const version =
      typeof pkg === "object" && pkg !== null && "version" in pkg
        ? pkg.version
        : null
    return typeof version === "string" ? version : null
  } catch {
    return null
  }
}

/** The service over its parts. Exported for the test of the stop. */
export function serviceOf(parts: {
  db: Db
  executor: Executor
  triggers: Triggers
  server: HttpServer
  sampler?: Pick<MachineSampler, "stop">
  notifier?: Pick<Notifier, "stop">
  sweeper?: Pick<Sweeper, "stop">
  recovered: string[]
}): Service {
  const { db, executor, triggers, server, sampler, notifier, sweeper } = parts
  let stopped: Promise<string[]> | undefined
  return {
    url: server.url,
    recovered: parts.recovered,
    stop() {
      stopped ??= (async () => {
        // Each part stops, also when an earlier one failed: a part left
        // running would keep a claude child alive. The first error comes
        // out at the end.
        const errors: unknown[] = []
        const attempt = async <T>(work: () => Promise<T>) => {
          try {
            return await work()
          } catch (error) {
            errors.push(error)
            return undefined
          }
        }
        // The queue stops first, so no slot starts a run during the stop.
        await attempt(() => triggers.stop())
        await attempt(async () => sampler?.stop())
        await attempt(async () => notifier?.stop())
        // A new run gets 503 from here. The live runs write to the pool, so
        // the pool closes after them.
        const held = await attempt(() => executor.suspend())
        await attempt(() => server.stop())
        // A sweep that is in flight reads the pool, so the pool closes after
        // it. The live runs let go first.
        await attempt(async () => sweeper?.stop())
        await attempt(() => db.close())
        if (errors.length > 0) throw errors[0]
        return held ?? []
      })()
      return stopped
    },
  }
}

/**
 * The stop for a deploy on SIGTERM and SIGINT: stops the service, and exits
 * at the end of the stop, or at the bound. A second signal does nothing.
 */
export function stopOnSignals(
  service: Pick<Service, "stop">,
  options: { boundMs?: number; log?: (line: string) => void } = {}
): void {
  const boundMs = options.boundMs ?? stopBoundMs
  const log = options.log ?? ((line: string) => console.warn(line))
  let stopping = false
  const stop = (signal: string) => {
    if (stopping) return
    stopping = true
    log(`${signal}: stopping. The live runs resume at the next start.`)
    const bound = setTimeout(() => {
      log(
        `The stop took more than ${boundMs} ms. Exiting. The runs resume at the next start.`
      )
      process.exit(1)
    }, boundMs)
    service.stop().then(
      (held) => {
        clearTimeout(bound)
        log(`Stopped. ${held.length} live run(s) stopped.`)
        process.exit(0)
      },
      (error: unknown) => {
        clearTimeout(bound)
        log(error instanceof Error ? error.message : String(error))
        process.exit(1)
      }
    )
  }
  process.on("SIGTERM", () => stop("SIGTERM"))
  process.on("SIGINT", () => stop("SIGINT"))
}

if (import.meta.main) {
  const service = await startService({
    env: process.env,
    agentsDir: resolve(import.meta.dir, "../agents"),
    staticDir: resolve(import.meta.dir, "../web/dist"),
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
  console.log(`Service at ${service.url}`)
  stopOnSignals(service)
}
