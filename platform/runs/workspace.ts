// The workspace of a run in the executor (M4 6.6). The executor calls these
// at each moment of the table:
//
//   the run starts      open: the proxy, the volume, the container, and the
//                       clone of the repository
//   the run waits       pause: the container stops, the volume stays
//   the run goes on     open: the proxy and the container start again
//   the run succeeds    end: the container and the volume go
//   it fails or stops   end: the container goes, the volume stays until the
//                       keep time
//
// A cancel calls kill() before it interrupts the run (D15). The stop for a
// deploy calls nothing here: a command must outlive it (M4 6.5).
//
// A retry from the failed step starts on a copy of the volume of the failed
// run (M4 6.5). The copy is made at the first open of the retry, so the run
// row is there and `running`, and the workspace row comes before the copy:
// the sweeper takes a volume with neither for an orphan. The row marks the
// copy as pending until it ends, so an open after a crash during the copy
// makes it again.
//
// A copy holds the clone of the failed run, so it gets no new clone.
//
// The sweeper (platform/sandbox/sweeper.ts) removes what is left.

import type { Agent, ToolSandbox } from "../define"
import type { Db } from "../db/pool"
import {
  getWorkspace,
  insertWorkspace,
  keepWorkspace,
  markWorkspaceCopied,
  markWorkspaceRemoved,
  setBaseCommit,
} from "../db/workspaces"
import type { RunTicket } from "../db/runs"
import type { GitHubClient } from "../github/app"
import { hasClone, type Mirrors } from "../repo/mirror"
import { createRunRepository } from "../repo/pull-request"
import {
  LIST_LIMIT_MS,
  SandboxError,
  sandboxName,
  type Egress,
  type Sandbox,
} from "../sandbox"

const dayMs = 24 * 60 * 60 * 1000

/** The sandbox of one run, as a tool sees it (M4 6.4). */
export function bindSandbox(
  sandbox: Sandbox,
  runId: string,
  commandSec: number
): ToolSandbox {
  return {
    commandSec,
    exec: (callId, command, limits) =>
      sandbox.exec(runId, callId, command, limits),
    status: (callId) => sandbox.status(runId, callId),
    readFile: (path, maxBytes) => sandbox.readFile(runId, path, maxBytes),
    writeFile: (path, bytes) => sandbox.writeFile(runId, path, bytes),
  }
}

/**
 * The branch that `pr.open` creates (M4 6.7 step 4). A ticket run gets the
 * branch of its issue and attempt, which the ticket loop looks for. The model
 * does not choose it.
 */
export function workspaceBranch(
  agentId: string,
  run: { number: number; ticket?: RunTicket | null }
): string {
  const { ticket } = run
  return ticket == null
    ? `agent/${agentId}/${run.number}`
    : `agent/${agentId}/issue-${ticket.issue}-${ticket.attempt}`
}

/**
 * The branch of any run of an agent, for a reader: `<run>` is the number. An
 * agent with a tickets trigger also names the branch of a ticket run.
 */
export function workspaceBranchPattern(
  agentId: string,
  tickets: boolean
): string {
  const run = `agent/${agentId}/<run>`
  return tickets ? `${run} or agent/${agentId}/issue-<issue>-<attempt>` : run
}

/** The workspace of a run that runs. */
export type OpenWorkspace = {
  /** The sandbox for the tools. */
  sandbox: ToolSandbox
  /**
   * True when this open made a new volume or a new clone: at the first
   * stream, or at a later one whose volume was gone or whose clone was cut
   * off.
   */
  fresh: boolean
}

export type Workspaces = {
  /**
   * Makes the workspace of a run at its first stream, and starts it again at
   * each later one. A sandbox with no repository gets a clone of the base
   * commit. Returns undefined for an agent with no workspace. Throws when the
   * workspace cannot start: the run then fails with kind `start`. An abort of
   * the signal ends the fetch and the clone, and open then throws.
   */
  open(
    run: { id: string; number: number; ticket?: RunTicket | null },
    agent: Agent,
    options?: {
      /**
       * The failed run of a retry from the failed step. The first open copies
       * its volume. The failed run and its workspace do not change.
       */
      copyFrom?: string
      /** Stops the fetch and the clone of the repository. */
      signal?: AbortSignal
    }
  ): Promise<OpenWorkspace | undefined>
  /** Stops the container and the proxy of a run that waits. Never throws. */
  pause(runId: string, agent: Agent): Promise<void>
  /**
   * Removes what the end of a run leaves (M4 6.6). A run with no workspace
   * costs one query. Never throws: the run has ended already.
   */
  end(runId: string, state: "succeeded" | "failed" | "cancelled"): Promise<void>
  /** Kills every command of a run, before a cancel. Never throws. */
  kill(runId: string): Promise<void>
}

export type WorkspaceDeps = {
  db: Db
  /** With none, an agent with a workspace fails at its start. */
  sandbox?: Sandbox
  /** With none, an agent whose egress list is not empty fails at its start. */
  egress?: Egress
  /** With none, an agent with a workspace fails at its start. */
  mirrors?: Mirrors
  /** The GitHub App client. With none, `pr.open` has no repository. */
  github?: Pick<GitHubClient, "create" | "request">
  now: () => Date
  log: (message: string) => void
  /** `config.sandbox.keepDays`: the days that a kept volume stays. */
  keepDays: number
}

function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n")[0] ?? text
}

export function createWorkspaces(deps: WorkspaceDeps): Workspaces {
  const { db, sandbox, egress, mirrors, github, now, log, keepDays } = deps

  // A failure of a cleanup must not change how the run ended. The sweeper
  // finds what is left.
  async function quietly(what: string, work: () => Promise<void>) {
    try {
      await work()
    } catch (error) {
      log(`${what} failed: ${describeError(error)}`)
    }
  }

  return {
    async open(run, agent, options = {}) {
      const { workspace } = agent
      if (workspace === undefined) return undefined
      if (sandbox === undefined) {
        throw new Error(
          "The service has no sandbox, so an agent with a workspace cannot run."
        )
      }
      if (mirrors === undefined) {
        throw new Error(
          "The service has no repository mirror, so an agent with a workspace cannot run."
        )
      }
      if (egress === undefined && workspace.egress.length > 0) {
        throw new Error(
          "The service has no egress proxy, so an agent with an egress list cannot run."
        )
      }
      // The proxy first: the container mounts the folder of its socket. An
      // empty list removes a proxy of an earlier start, so the sandbox has
      // no network.
      const way = await egress?.start(run.id, workspace.egress)
      const known = await getWorkspace(db, run.id)
      const { copyFrom, signal } = options
      let row = known
      if (row === null) {
        const source =
          copyFrom === undefined ? null : await getWorkspace(db, copyFrom)
        row = await insertWorkspace(db, {
          runId: run.id,
          volume: sandboxName(run.id),
          branch: workspaceBranch(agent.id, run),
          // The copy holds the clone of the failed run, from its base.
          ...(source?.baseCommit == null
            ? {}
            : { baseCommit: source.baseCommit }),
          copyPending: copyFrom !== undefined,
        })
      }
      const copying =
        copyFrom !== undefined && (known === null || known.copyPending)
      if (copying) {
        // A crash or a stop during the copy left a part of it, which the
        // model would take for the work of the failed run. It goes, and the
        // copy starts again.
        if (known !== null) await sandbox.remove(run.id)
        await copyVolume(sandbox, copyFrom, run.id, workspace.image)
        await markWorkspaceCopied(db, run.id)
      }
      // A row with no container is a run that a crash cut off between the
      // row and the container, or a container that is gone. Its volume can
      // be gone too. A copy is not fresh: it holds the work of the failed run.
      let fresh = known === null && copyFrom === undefined
      const started =
        !copying && known !== null && (await startAgain(sandbox, run.id))
      if (!started) {
        fresh ||= !(await hasVolume(sandbox, run.id))
        const { memoryMb, cpus, pids, diskGb } = workspace.limits
        await sandbox.create(run.id, {
          image: workspace.image,
          limits: { memoryMb, cpus, pids, diskMb: diskGb * 1024 },
          ...(way === undefined ? {} : { egress: way }),
        })
      }
      const bound = bindSandbox(sandbox, run.id, workspace.limits.commandSec)
      let baseCommit = row.baseCommit
      // No repository: the first stream, a new volume, or a clone that a stop
      // or a crash cut off.
      if (!(await hasClone(bound))) {
        // A container that was there can still run the clone of a service
        // that stopped.
        if (started) await sandbox.kill(run.id)
        const checkout = await mirrors.prepare(
          {
            agentId: agent.id,
            repository: workspace.repository,
            runId: run.id,
            branch: row.branch,
            baseCommit: row.baseCommit,
          },
          signal
        )
        // Before the clone, so the row of a run with a repository always
        // names its base commit.
        if (row.baseCommit === null) {
          await setBaseCommit(db, run.id, checkout.baseCommit)
        }
        baseCommit = checkout.baseCommit
        // Also in a container that was there: a stop cut its clone off, so
        // the workspace is new.
        if (await checkout.clone(bound, signal)) fresh = true
      }
      if (github !== undefined && baseCommit !== null) {
        bound.repository = createRunRepository({
          github,
          mirrors,
          name: workspace.repository,
          runId: run.id,
          branch: row.branch,
          baseCommit,
          ticket: run.ticket ?? null,
        })
      }
      return { sandbox: bound, fresh }
    },

    async pause(runId, agent) {
      if (sandbox === undefined || agent.workspace === undefined) return
      await quietly(`The stop of the sandbox of the run ${runId}`, () =>
        sandbox.stop(runId)
      )
      if (egress !== undefined) {
        await quietly(`The stop of the proxy of the run ${runId}`, () =>
          egress.stop(runId)
        )
      }
    },

    async end(runId, state) {
      if (sandbox === undefined) return
      await quietly(
        `The end of the workspace of the run ${runId}`,
        async () => {
          const row = await getWorkspace(db, runId)
          if (row === null || row.state !== "live") return
          if (state === "succeeded") {
            await sandbox.remove(runId)
          } else {
            await sandbox.removeContainer(runId)
          }
          // After the sandbox: its container mounts the folder of the proxy.
          await egress?.remove(runId)
          if (state === "succeeded") {
            await markWorkspaceRemoved(db, runId)
          } else {
            await keepWorkspace(
              db,
              runId,
              new Date(now().getTime() + keepDays * dayMs)
            )
          }
        }
      )
    },

    async kill(runId) {
      if (sandbox === undefined) return
      try {
        await sandbox.kill(runId)
      } catch (error) {
        // No container, or one that does not run, has no command to kill.
        if (
          error instanceof SandboxError &&
          (error.code === "no_sandbox" || error.code === "stopped")
        ) {
          return
        }
        log(
          `The kill of the commands of the run ${runId} failed: ${describeError(error)}`
        )
      }
    },
  }
}

async function copyVolume(
  sandbox: Sandbox,
  fromRunId: string,
  toRunId: string,
  image: string
): Promise<void> {
  try {
    await sandbox.copyVolume(fromRunId, toRunId, image)
  } catch (error) {
    if (error instanceof SandboxError && error.code === "no_sandbox") {
      throw new Error(
        "The volume of the failed run is gone, so its work cannot be copied. Retry it from the start.",
        { cause: error }
      )
    }
    throw error
  }
}

// With a time limit, so a hung Podman fails the start and does not hold it.
async function hasVolume(sandbox: Sandbox, runId: string): Promise<boolean> {
  return (await sandbox.list({ timeLimitMs: LIST_LIMIT_MS })).some(
    (entry) => entry.kind === "volume" && entry.runId === runId
  )
}

// True when the container of the run runs now. False when it has none.
async function startAgain(sandbox: Sandbox, runId: string): Promise<boolean> {
  try {
    await sandbox.start(runId)
    return true
  } catch (error) {
    if (error instanceof SandboxError && error.code === "no_sandbox") {
      return false
    }
    throw error
  }
}
