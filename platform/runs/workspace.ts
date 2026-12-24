// The workspace of a run in the executor (M4 6.6). The executor calls these
// at each moment of the table:
//
//   the run starts      open: the proxy, the volume, the container, and the
//                       clone of the repository
//   the run waits       pause: the container stops, the volume stays
//   the run goes on     open: the proxy and the container start again
//   the run ends        end: the container goes, the volume stays until the
//                       keep time, so a follow-up can go on in it
//                       (interactive session 5.2)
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
// A follow-up starts on a copy of the volume of the run that it continues in
// the same way (interactive session 5.2). A copy takes the base commit, the
// repository and the branch of its source row, so each run of a chat works on
// one repository and one branch. It also takes the GitHub record of the run
// that it continues or retries (5.8), so its pr.open updates the pull request
// of the chat. The first run of a chat records the repository of its agent.
//
// A copy holds the clone of the failed run, so it gets no new clone. It pins
// its base commit and the pushed commit of its GitHub record in the mirror
// under its own run id before the copy counts as done: the sweeper removes
// the refs of the source with its volume.
//
// The sweeper (platform/sandbox/sweeper.ts) removes what is left.
//
// An agent whose `claude` runs in its sandbox (M4 6.3, design B) also has a
// model proxy, which opens before the container and closes when it stops
// (M4 6.6). Each open of such a run ends every process that a stop left in
// its container before `claude` starts again (M4 6.5 step 2). A container
// that does not fit the run now (no mount of the model proxy, or an image
// with another `claude` than the SDK) goes, and a new one starts on the same
// volume.
//
// The service writes the `sandbox` event of a run here, from the host, when
// its container changes state (interactive session 5.7): `starting` at each
// open, `running` when `claude` is attached, and `stopped` when the run
// waits. Code in the sandbox cannot forge it. An open and a pause write
// outside a stream, into the log. The attach comes in the stream, so its
// event takes a seq of the stream (`streamLine`).

import { egressRefusals } from "../blocked/detect"
import { resolveModel } from "../budget/prices"
import { insertBlockedAttempts } from "../db/blocked-attempts"
import {
  findLateWrite,
  getGitHubWrite,
  insertGitHubWrite,
  landGitHubWrite,
  readGitHubRecord,
  setPullRequest,
} from "../db/github-writes"
import { getRepositoryNetwork } from "../db/repository-networks"
import {
  appendServiceEvents,
  getRun,
  type RunRecord,
  type RunTicket,
} from "../db/runs"
import {
  getWorkspace,
  insertWorkspace,
  keepWorkspace,
  markWorkspaceCopied,
  moveWorkspaceBranch,
  recordWorkspaceMemory,
  setBaseCommit,
  setWorkspaceNetwork,
  setWorkspaceSession,
  type RunWorkspace,
} from "../db/workspaces"
import { ToolError } from "../define"
import { defaultImage } from "../define/agent"
import { modelProxyRun, type ModelProxy } from "../model-proxy"
import { ProfileImageError, type ProfileImages } from "../profile/image"
import { PROFILE_FILE_MAX_BYTES, readProfile } from "../profile/load"
import {
  profileNotice,
  profileOfRow,
  runWorkspaceRows,
  type RunProfile,
} from "../profile/run"
import { hasClone, type Mirrors } from "../repo/mirror"
import {
  createRunRepository,
  type CommitIdentity,
  type GitHubRecords,
} from "../repo/pull-request"
import {
  bundledCli,
  type CliVersion,
  cliVersionOnDisk,
} from "../runtime/child-detail"
import {
  CLAUDE_CONFIG_DIR,
  CLAUDE_HOME,
  isSessionId,
  type RunContainer,
} from "../runtime/sandboxed"
import {
  LIST_LIMIT_MS,
  SandboxError,
  sandboxName,
  type Egress,
  type Sandbox,
  type SandboxMemory,
  type SandboxSpec,
} from "../sandbox"
import {
  expectedImage,
  buildFilesHash,
  imageMismatch,
  sandboxBuildHash,
  type ExpectedImage,
} from "../sandbox/image-fit"
import {
  DEFAULT_NETWORK,
  egressNetwork,
  lowerNetwork,
  runNetwork,
  type NetworkLevel,
} from "../sandbox/network"
import { copySourceOf } from "./chain"

import type {
  SandboxEvent,
  SandboxState,
  StoredEvent,
} from "@jrnxf/agents/chat/protocol"

import type { Db } from "../db/pool"
import type { Agent, ToolSandbox } from "../define"
import type { GitHubClient } from "../github/app"

const dayMs = 24 * 60 * 60 * 1000

/**
 * The level that caps a run with this row, or null when the row is of
 * another repository. A row from before its level ran at the default.
 */
function rowLevel(row: RunWorkspace, repository: string): NetworkLevel | null {
  if (
    row.repository !== null &&
    row.repository.toLowerCase() !== repository.toLowerCase()
  ) {
    return null
  }
  return row.network ?? DEFAULT_NETWORK
}

/** The runs just before a run: the run that it copies and the run that it retries. */
function runsBefore(
  run: Pick<RunRecord, "trigger" | "retryOf" | "continues">,
): string[] {
  const ids: string[] = []
  for (const id of [copySourceOf(run), run.retryOf]) {
    if (id !== null && !ids.includes(id)) ids.push(id)
  }
  return ids
}

/** The sandbox of one run, as a tool sees it (M4 6.4). */
export function bindSandbox(
  sandbox: Sandbox,
  runId: string,
  commandSec: number,
): ToolSandbox {
  return {
    commandSec,
    exec: (callId, command, limits) =>
      sandbox.exec(runId, callId, command, limits),
    status: (callId) => sandbox.status(runId, callId),
    kill: (callId) => sandbox.kill(runId, callId),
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
  run: { number: number; ticket?: RunTicket | null },
): string {
  const { ticket } = run
  return ticket == null
    ? `agent/${agentId}/${run.number}`
    : `agent/${agentId}/issue-${ticket.issue}-${ticket.attempt}`
}

/**
 * True when the branch is the one of the run itself (`workspaceBranch`), or
 * one that a renew gave it: that branch with the suffix `-2`, `-3` and so on.
 */
function ownBranch(
  agentId: string,
  run: { number: number; ticket?: RunTicket | null },
  branch: string,
): boolean {
  const own = workspaceBranch(agentId, run)
  return (
    branch === own ||
    (branch.startsWith(`${own}-`) && /^\d+$/.test(branch.slice(own.length + 1)))
  )
}

/**
 * The branch of a chat after its pull request merged or closed (interactive
 * session 5.8): the branch of the current run, with the suffix `-2` when the
 * chat is on it already, and the next number when it is on a suffix.
 */
export function renewedBranch(
  agentId: string,
  run: { number: number },
  current: string,
): string {
  const own = workspaceBranch(agentId, run)
  if (current === own) return `${own}-2`
  const suffix = current.startsWith(`${own}-`)
    ? current.slice(own.length + 1)
    : ""
  return /^\d+$/.test(suffix) ? `${own}-${Number(suffix) + 1}` : own
}

/** The ref of a new base commit in the clone of a run, after a renew (5.8). */
export const NEW_BASE_REF = "refs/agents/base"

/**
 * The branch of a new workspace row. A chat keeps one branch (interactive
 * session 5.2), so a copy (a follow-up, a retry from the failed step, and a
 * retry from the start of a follow-up) takes the branch of its source, and
 * its pr.open updates the pull request of the chat (5.8). A ticket run
 * always takes the branch of its own attempt, also on a copy (retry from a
 * workspace spec 3.1): the ticket loop looks for that branch.
 */
function branchOfCopy(
  agentId: string,
  run: { number: number; ticket?: RunTicket | null },
  source: RunWorkspace | null,
): string {
  return source !== null && run.ticket == null
    ? source.branch
    : workspaceBranch(agentId, run)
}

/**
 * The branch of any run of an agent, for a reader: `<run>` is the number. An
 * agent with a tickets trigger also names the branch of a ticket run.
 */
export function workspaceBranchPattern(
  agentId: string,
  tickets: boolean,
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
  /**
   * The container in which `claude` runs (M4 6.3). Undefined with no model
   * proxy, where `claude` runs on the host.
   */
  container?: RunContainer
  /** The run profile of the run, with the limits of its sandbox. */
  profile: RunProfile
  /**
   * The session of `claude` in the volume, from the workspace row (M4 6.5).
   * Null before the first system:init, when the row holds no UUID, or when
   * the volume is new and so holds no session.
   */
  sessionId?: string | null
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
    // `model`: the model of the run that the executor checked (interactive
    // session spec 5.6). Null or absent: the model of the agent.
    run: Pick<
      RunRecord,
      "id" | "number" | "trigger" | "retryOf" | "continues"
    > & {
      /** The repository of the start (M4 6.15). Null: the one of the agent. */
      repository?: string | null
      ticket?: RunTicket | null
      issue?: number | null
      model?: string | null
      /** The spend cap of the run. Null or absent: the cap of the agent. */
      maxUsd?: number | null
    },
    agent: Agent,
    options?: {
      /**
       * The failed run of a retry from the failed step, or the run that a
       * follow-up continues. The first open copies its volume. That run and
       * its workspace do not change.
       */
      copyFrom?: string
      /** Stops the fetch and the clone of the repository. */
      signal?: AbortSignal
      /**
       * The run profile that admission reserved the memory of. With none,
       * open reads it: of the row, or the current one of the repository.
       */
      profile?: RunProfile
    },
  ): Promise<OpenWorkspace | undefined>
  /** Stops the container and the proxy of a run that waits. Never throws. */
  pause(runId: string, agent: Agent): Promise<void>
  /**
   * Removes what the end of a run leaves (M4 6.6), and keeps its volume for
   * the keep time. A run with no workspace costs one query. Never throws: the
   * run has ended already. True when it kept the workspace row.
   */
  end(runId: string): Promise<boolean>
  /** Kills every command of a run, before a cancel. Never throws. */
  kill(runId: string): Promise<void>
}

export type WorkspaceDeps = {
  db: Db
  /** With none, an agent with a workspace fails at its start. */
  sandbox?: Sandbox
  /** With none, a run at a network level other than none fails at its start. */
  egress?: Egress
  /** With none, an agent with a workspace fails at its start. */
  mirrors?: Mirrors
  /** The GitHub App client. With none, `pr.open` has no repository. */
  github?: Pick<GitHubClient, "create" | "request" | "moveBranch">
  /** The author and the committer of each commit of `pr.open`, or none. */
  commitIdentity?: CommitIdentity
  now: () => Date
  log: (message: string) => void
  /** `config.sandbox.keepDays`: the days that a kept volume stays. */
  keepDays: number
  /**
   * The model proxy of the runs (M4 6.11). With none, an agent with a
   * workspace keeps its `claude` on the host, as before design B.
   */
  modelProxy?: ModelProxy
  /**
   * The `claude` version that the image must hold (M4 6.12). The default is
   * the version that ships with the pinned SDK.
   */
  claudeVersion?: string
  /**
   * Gets each `sandbox` event that the service wrote into the log of a run,
   * for its live views.
   */
  onEvent?: (run: RunRef, event: StoredEvent) => void
  /**
   * Puts the `sandbox` event of the attach of `claude` into the live stream
   * of the run, which gives it its seq. With none, the attach writes no
   * event.
   */
  streamLine?: (runId: string, line: SandboxEvent) => void
  /**
   * The images of the run profiles (run profile spec 3.6). With none, a run
   * whose approved profile has an image file fails at its start.
   */
  profileImages?: Pick<ProfileImages, "ensure">
}

type RunRef = { id: string; agentId: string }

function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n")[0] ?? text
}

/**
 * The GitHub record of the workspace row of a run and its write records, for
 * pr.open (interactive session 5.8). `name` is the repository of the chat,
 * for a row from before migration 0043.
 */
function githubRecords(db: Db, runId: string, name: string): GitHubRecords {
  return {
    async read() {
      const record = await readGitHubRecord(db, runId)
      if (record === null) {
        throw new Error(`The run ${runId} has no workspace row.`)
      }
      return { ...record, repository: record.repository ?? name }
    },
    writing: (write) => insertGitHubWrite(db, write),
    write: (call) => getGitHubWrite(db, { runId, ...call }),
    async late(afterOid) {
      const record = await this.read()
      return findLateWrite(db, {
        repository: record.repository,
        branch: record.branch,
        afterOid,
      })
    },
    landed: (write, options) => landGitHubWrite(db, runId, write, options),
    pullRequest: (number) => setPullRequest(db, runId, number),
  }
}

// What a service started now would expect, from the build files and the
// SDK on disk now. Undefined when they cannot be read, as after a deploy
// to a new folder that removed the old one.
function expectedOnDisk(): ExpectedImage | undefined {
  try {
    const claude = cliVersionOnDisk()
    return claude === null ? undefined : { claude, build: buildFilesHash() }
  } catch {
    return undefined
  }
}

export function createWorkspaces(deps: WorkspaceDeps): Workspaces {
  const { db, sandbox, egress, mirrors, github, now, log, keepDays } = deps
  const { modelProxy } = deps

  // True when `claude` of the agent runs in its sandbox.
  const inSandbox = (agent: Agent) =>
    modelProxy !== undefined && agent.workspace !== undefined

  // A failure of a cleanup must not change how the run ended. The sweeper
  // finds what is left.
  async function quietly(what: string, work: () => Promise<void>) {
    try {
      await work()
    } catch (error) {
      log(`${what} failed: ${describeError(error)}`)
    }
  }

  // The hosts that the egress proxy refused for a run (blocked attempts
  // spec). A failed read or write only logs.
  async function recordRefusedHosts(runId: string): Promise<void> {
    if (egress === undefined) return
    await quietly(
      `The read of the refused hosts of the run ${runId}`,
      async () => {
        const refused = egressRefusals(await egress.log(runId))
        if (refused.length === 0) return
        const owner = await getRun(db, runId)
        if (owner === null) return
        await insertBlockedAttempts(
          db,
          { runId, agentId: owner.agentId },
          refused,
        )
      },
    )
  }

  // The memory of the container of a run, read before it stops or goes: the
  // control group goes with the container. A failed read gives none, and the
  // stop goes on. A container that is gone or stopped has nothing to read:
  // the stop that ended its life kept its read.
  async function readMemory(runId: string): Promise<SandboxMemory | null> {
    if (sandbox === undefined) return null
    try {
      return await sandbox.memory(runId)
    } catch (error) {
      if (
        error instanceof SandboxError &&
        (error.code === "no_sandbox" || error.code === "stopped")
      ) {
        return null
      }
      log(
        `The memory of the sandbox of the run ${runId} could not be read: ${describeError(error)}`,
      )
      return null
    }
  }

  // Keeps a read in the record of the run, once its container stopped or
  // went: a container that lives on would count its kills again.
  async function keepMemory(runId: string, read: SandboxMemory | null) {
    if (read === null) return
    await quietly(`The memory record of the run ${runId}`, () =>
      recordWorkspaceMemory(db, runId, read),
    )
  }

  // The state of the container of a run, in its log, outside a stream
  // (interactive session 5.7). The seq comes after every event in the log,
  // and the next stream starts after it. A failed write changes nothing for
  // the run: the chip shows an old state.
  async function writeState(run: RunRef, state: SandboxState) {
    await quietly(
      `The ${state} event of the sandbox of the run ${run.id}`,
      async () => {
        const events = await appendServiceEvents(db, run.id, [
          { type: "sandbox", state },
        ])
        for (const event of events) deps.onEvent?.(run, event)
      },
    )
  }

  // A start at another level than the start before it: one line in the
  // transcript (M4 6.15). A failed write changes nothing for the run.
  async function writeNetwork(
    run: RunRef,
    from: NetworkLevel,
    to: NetworkLevel,
  ) {
    await quietly(
      `The network event of the sandbox of the run ${run.id}`,
      async () => {
        const events = await appendServiceEvents(db, run.id, [
          { type: "sandbox.network", from, to },
        ])
        for (const event of events) deps.onEvent?.(run, event)
      },
    )
  }

  // The line of run profile spec 3.7, read from the mirror, never from the
  // workspace. A failed read changes nothing for the run.
  async function writeProfileNotice(
    run: RunRef,
    repository: string,
    commit: string,
    profile: RunProfile,
  ) {
    const files = mirrors
    if (files === undefined) return
    await quietly(`The run profile line of the run ${run.id}`, async () => {
      const exists = files.exists?.bind(files)
      const head = await readProfile(
        (paths) =>
          files.files(repository, commit, paths, {
            maxBytes: PROFILE_FILE_MAX_BYTES,
          }),
        exists && ((paths) => exists(repository, commit, paths)),
      )
      const notice = profileNotice(profile.hash, head)
      if (notice === null) return
      const events = await appendServiceEvents(db, run.id, [
        { type: "sandbox.profile", notice },
      ])
      for (const event of events) deps.onEvent?.(run, event)
    })
  }

  // The image of a run (run profile spec 3.6): the image of its profile
  // when the profile has an image file, else the image of the agent. The
  // image file builds on the base image, so an agent with an image of its
  // own keeps it. A build at the start writes one line into the transcript.
  // A failed build fails the start, with the end of the build output.
  async function runImage(
    run: RunRef,
    repository: string,
    agentImage: string,
    profile: RunProfile,
  ): Promise<string> {
    const { hash, containerfile } = profile
    if (hash === null || containerfile === null) return agentImage
    if (agentImage !== defaultImage) {
      log(
        `The run ${run.id} keeps the image ${agentImage} of its agent: the image file of the run profile of ${repository} builds on ${defaultImage}.`,
      )
      return agentImage
    }
    const images = deps.profileImages
    if (images === undefined) {
      throw new Error(
        `The run profile of ${repository} has an image file, and the service has no image builder, so the run cannot start.`,
      )
    }
    let line: Promise<void> | undefined
    const result = await images.ensure(
      { repository, hash, containerfile },
      {
        onBuild: () => {
          line = quietly(
            `The image build line of the run ${run.id}`,
            async () => {
              const events = await appendServiceEvents(db, run.id, [
                { type: "sandbox.profile", notice: "building" },
              ])
              for (const event of events) deps.onEvent?.(run, event)
            },
          )
        },
      },
    )
    await line
    if (result.ok) {
      if (result.how === "built") {
        log(
          `The run ${run.id} built the image ${result.image} of ${repository}.`,
        )
      }
      return result.image
    }
    throw new ProfileImageError(result.reason, result.output.trim())
  }

  async function closeModel(runId: string) {
    if (modelProxy === undefined) return
    await quietly(
      `The close of the model proxy of the run ${runId}`,
      async () => {
        await modelProxy.close(runId)
      },
    )
  }

  // The hash of the build files and the `claude` version of the SDK are
  // read now, at the start of the service. A deploy that writes new files
  // into this folder before the restart must not change what this version
  // accepts: the SDK that this process loaded speaks to the `claude` of its
  // own version. A service with no build files or no SDK version still
  // starts: `sandboxStartProblems` logs why once, and each run with a
  // sandbox reports it.
  const cli: CliVersion =
    deps.claudeVersion === undefined
      ? bundledCli()
      : { version: deps.claudeVersion }
  try {
    sandboxBuildHash()
  } catch {
    // Each run with a sandbox throws it again.
  }

  // The image must hold the `claude` of the pinned SDK (M4 6.12): the SDK
  // and the binary speak one protocol. It must also come from the build
  // files of this service. `agents sandbox ensure` uses the same check.
  function expected(): ExpectedImage {
    if ("error" in cli) {
      throw new Error(
        `The service could not read the claude version of its Agent SDK at its start: ${cli.error}. Install the dependencies of the service again, then restart the service.`,
      )
    }
    return expectedImage(cli.version)
  }

  async function fitsImage(box: Sandbox, runId: string): Promise<boolean> {
    const labels = await box.imageLabels(runId)
    return imageMismatch(labels, expected()) === undefined
  }

  async function checkClaude(box: Sandbox, runId: string, image: string) {
    const labels = await box.imageLabels(runId)
    const why = imageMismatch(labels, expected())
    if (why !== undefined) {
      // A deploy in this folder built the image of the next version, and
      // the service has not restarted yet. A new build cannot fix it.
      const onDisk = expectedOnDisk()
      if (onDisk !== undefined && imageMismatch(labels, onDisk) === undefined) {
        throw new Error(
          `The sandbox image ${image} was built for the build files and the SDK that are now on disk, and this service started with others. Restart the service.`,
        )
      }
      // The labels of a custom image come from the default image it is
      // built from.
      throw new Error(
        image === defaultImage
          ? `The sandbox image ${why}. Build it with: agents sandbox ensure. If a deploy of a new version built this image, restart the service instead.`
          : `The sandbox image ${image} ${why}. Build ${defaultImage} with: agents sandbox ensure, then build ${image} again from it.`,
      )
    }
  }

  /**
   * The lowest level of the runs before a run with no row (M4 6.15, D26):
   * the run that it copies (a step retry or a follow-up) and the run that it
   * retries. A run before that wrote no row passes the walk on to the runs
   * before it. Null for a new chat.
   */
  async function levelBefore(
    run: Pick<RunRecord, "id" | "trigger" | "retryOf" | "continues">,
    repository: string,
  ): Promise<NetworkLevel | null> {
    let cap: NetworkLevel | null = null
    const seen = new Set<string>([run.id])
    const queue = runsBefore(run)
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      if (seen.has(id)) continue
      seen.add(id)
      const row = await getWorkspace(db, id)
      if (row !== null) {
        const level = rowLevel(row, repository)
        if (level !== null)
          cap = cap === null ? level : lowerNetwork(cap, level)
        continue
      }
      const earlier = await getRun(db, id)
      if (earlier !== null) queue.push(...runsBefore(earlier))
    }
    return cap
  }

  return {
    async open(run, agent, options = {}) {
      const { workspace } = agent
      if (workspace === undefined) return undefined
      if (sandbox === undefined) {
        throw new Error(
          "The service has no sandbox, so an agent with a workspace cannot run.",
        )
      }
      if (mirrors === undefined) {
        throw new Error(
          "The service has no repository mirror, so an agent with a workspace cannot run.",
        )
      }
      const { copyFrom, signal } = options
      // The repository of the chat (M4 6.15), in the order that admission
      // reads the run profile with.
      const { known, source, repository } = await runWorkspaceRows(
        db,
        run,
        workspace.repository,
        copyFrom,
      )
      if (repository === null) {
        throw new Error(
          `The run ${run.id} has no repository. Start it again and pick one.`,
        )
      }
      // Read at each start and each resume, so a lower level applies at the
      // next resume of a run that waits. A raise applies only to a new run
      // (M4 6.15, D26): a resume, a retry or a follow-up keeps at most the
      // level of the run before it, so a chat never gets more network than
      // it had.
      const level = runNetwork(
        await getRepositoryNetwork(db, repository),
        workspace.maxNetwork,
      )
      const cap =
        known === null
          ? await levelBefore(run, repository)
          : rowLevel(known, repository)
      const network = cap === null ? level : lowerNetwork(level, cap)
      // A new run, a retry and a follow-up take the current approved profile
      // of the repository. A resume keeps the one of its row (run profile
      // spec 3.3).
      const profile =
        options.profile ?? (await profileOfRow(db, known, repository))
      const { limits } = profile
      if (egress === undefined && network !== "none") {
        throw new Error(
          `The service has no egress proxy, so a run at network level ${network} cannot run.`,
        )
      }
      await writeState({ id: run.id, agentId: agent.id }, "starting")
      const image = await runImage(
        { id: run.id, agentId: agent.id },
        repository,
        workspace.image,
        profile,
      )
      // The proxy first: the container mounts the folder of its socket.
      // Level none removes a proxy of an earlier start, so the sandbox has
      // no network.
      const way = await egress?.start(
        run.id,
        egressNetwork(network, workspace.egress),
      )
      // Before the container too: it mounts the folder of the socket, and
      // `claude` in it must not reach a closed socket.
      const proxyRun = inSandbox(agent)
        ? modelProxyRun(
            agent,
            run.model ?? resolveModel(agent.model),
            network,
            run.maxUsd ?? null,
          )
        : undefined
      const model =
        proxyRun === undefined
          ? undefined
          : await modelProxy?.open(run.id, proxyRun)
      let row = known
      if (row === null) {
        // The GitHub record comes from the run that this run continues or
        // retries (5.8). A retry from the start of a follow-up copies the
        // volume of the run before it, and takes the record of the failed
        // follow-up. That volume is kept only when the follow-up ended
        // before its checkpoint (5.2), so with no step and no write: its
        // pushed commit is the one of the source, whose refs the lease holds
        // for the pin below.
        // A ticket run takes none: it has a branch of its own and always
        // creates its pull request (retry from a workspace spec 3.1).
        const recorded =
          run.ticket != null
            ? null
            : source !== null &&
                run.retryOf !== null &&
                run.retryOf !== copyFrom
              ? ((await getWorkspace(db, run.retryOf)) ?? source)
              : source
        row = await insertWorkspace(db, {
          runId: run.id,
          volume: sandboxName(run.id),
          branch: branchOfCopy(agent.id, run, source),
          // The copy holds the clone of the failed run, from its base.
          ...(source?.baseCommit == null
            ? {}
            : { baseCommit: source.baseCommit }),
          // A copy of a row from before the record has none.
          ...(source !== null && source.repository === null
            ? {}
            : { repository }),
          copyPending: copyFrom !== undefined,
          // The copy holds the session files of the failed run (M4 6.5).
          ...(isSessionId(source?.sessionId)
            ? { sessionId: source.sessionId }
            : {}),
          ...(recorded === null ? {} : { github: recorded }),
          // With the row, so a stop before the next write cannot lose the
          // cap of the next resume.
          network,
          profileHash: profile.hash,
        })
      }
      if (row.network !== network) {
        // The run page shows the level of the last start. A resume at
        // another level writes one line into the transcript.
        await setWorkspaceNetwork(db, run.id, network)
        if (row.network !== null) {
          await writeNetwork(
            { id: run.id, agentId: agent.id },
            row.network,
            network,
          )
        }
      }
      const copying =
        copyFrom !== undefined && (known === null || known.copyPending)
      if (copying) {
        // A crash or a stop during the copy left a part of it, which the
        // model would take for the work of the failed run. It goes, and the
        // copy starts again.
        if (known !== null) await sandbox.remove(run.id)
        await copyVolume(sandbox, copyFrom, run, image)
        // Before the mark: a done copy proves its pin, and the lease of the
        // source ends at the mark (source-lease.ts).
        if (row.baseCommit !== null) {
          await mirrors.pin(
            {
              agentId: agent.id,
              repository: repository,
              runId: run.id,
              branch: row.branch,
              baseCommit: row.baseCommit,
              pushedCommit: row.pushedCommit,
              // The copied clone holds the refs that the source run
              // fetched, so pr.open of the copy must know their commits.
              extrasOf: copyFrom,
            },
            signal,
          )
        }
        await markWorkspaceCopied(db, run.id)
      }
      // A row with no container is a run that a crash cut off between the
      // row and the container, or a container that is gone. Its volume can
      // be gone too. A copy is not fresh: it holds the work of the failed run.
      let fresh = known === null && copyFrom === undefined
      // A new volume holds no session of `claude` (M4 6.5). A new clone in
      // a volume that was there keeps it.
      let newVolume = fresh
      const { memoryMb, cpus, pids, diskGb } = limits
      const spec: SandboxSpec = {
        image,
        limits: { memoryMb, cpus, pids, diskMb: diskGb * 1024 },
        ...(way === undefined ? {} : { egress: way }),
        ...(model === undefined
          ? {}
          : { model: { socketDir: model.socketDir } }),
        // The executor writes the skills there before `claude` starts
        // (decision 0004).
        ...((workspace.skills?.length ?? 0) > 0 ? { skills: true } : {}),
      }
      // A container from before the model proxy, or from an image with
      // another `claude` than the SDK (M4 6.12) or from other build files,
      // cannot run this run, and a start does not change it. The workspace
      // and the session live in the volume (M4 6.5, 6.6), so a new
      // container on it loses nothing. The remove kills every process of the
      // old container, and keeps the volume. The check is the label, not the image id: an image built for
      // the next SDK before its deploy must not take the runs of this one.
      if (
        !copying &&
        known !== null &&
        model !== undefined &&
        !(
          (await sandbox.fits(run.id, spec)) &&
          (await fitsImage(sandbox, run.id))
        )
      ) {
        // A container that ran on through a deploy still holds the memory
        // of its life.
        const memory = await readMemory(run.id)
        await sandbox.removeContainer(run.id)
        await keepMemory(run.id, memory)
      }
      const started =
        !copying && known !== null && (await startAgain(sandbox, run.id))
      if (!started) {
        if (!(await hasVolume(sandbox, run.id))) newVolume = fresh = true
        await sandbox.create(run.id, spec)
      }
      if (model !== undefined) {
        // An old `claude` and its commands can live on after a stop of the
        // service (M4 6.5 step 2), and must not run beside the new one. The
        // kill comes before the check: the proxy is open again, and a check
        // that fails must not leave the old one with it.
        if (started) await sandbox.kill(run.id)
        await checkClaude(sandbox, run.id, image)
      }
      const bound = bindSandbox(sandbox, run.id, limits.commandSec)
      bound.network = network
      let baseCommit = row.baseCommit
      // The line of run profile spec 3.7. It never throws.
      let notice: Promise<void> | undefined
      // No repository: the first stream, a new volume, or a clone that a stop
      // or a crash cut off.
      if (!(await hasClone(bound))) {
        // A container that was there can still run the clone of a service
        // that stopped.
        if (started && model === undefined) await sandbox.kill(run.id)
        const checkout = await mirrors.prepare(
          {
            agentId: agent.id,
            repository: repository,
            runId: run.id,
            branch: row.branch,
            baseCommit: row.baseCommit,
          },
          signal,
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
        // The first start of a run says when its profile is not the one of
        // the default branch (run profile spec 3.7). The line is a help, so
        // the rest of the open does not wait for its read of the mirror. The
        // open waits for it at its end: the stream takes the next seq after
        // the events of the open.
        if (known === null) {
          notice = writeProfileNotice(
            { id: run.id, agentId: agent.id },
            repository,
            checkout.baseCommit,
            profile,
          )
        }
      }
      if (github !== undefined && baseCommit !== null) {
        bound.repository = createRunRepository({
          github,
          mirrors,
          records: githubRecords(db, run.id, repository),
          agentId: agent.id,
          name: repository,
          runId: run.id,
          branch: row.branch,
          baseCommit,
          ticket: run.ticket ?? null,
          issue: run.issue ?? null,
          inherited: !ownBranch(agent.id, run, row.branch),
          ...(deps.commitIdentity === undefined
            ? {}
            : { commitIdentity: deps.commitIdentity }),
          // The steps of 5.8 in their order: the mirror, the clone, then the
          // row, so a stop before the row leaves it as it was, and the next
          // call does them again.
          renew: async (from, stop) => {
            const head = await mirrors.head(repository, stop)
            const checkout = await mirrors.prepare(
              {
                agentId: agent.id,
                repository,
                runId: run.id,
                branch: from,
                baseCommit: head,
              },
              stop,
            )
            await checkout.fetch(bound, NEW_BASE_REF, stop)
            const branch = renewedBranch(agent.id, run, from)
            const moved = await moveWorkspaceBranch(db, run.id, {
              from,
              branch,
              baseCommit: head,
            })
            if (!moved) {
              throw new ToolError(
                "The branch of this chat changed during the call, so nothing was written. Call pr.open again.",
              )
            }
            return { branch, baseCommit: head, ref: NEW_BASE_REF }
          },
          // repo.fetch_ref: the mirror, then the clone.
          fetchRef: async (source, to, base, stop) => {
            const extra = await mirrors.extra(
              { repository, runId: run.id, base },
              source,
              stop,
            )
            await extra.fetch(bound, to, stop)
            return extra.commit
          },
        })
      }
      if (model === undefined) {
        // `claude` runs on the host, and the container is ready for the
        // tools.
        await writeState({ id: run.id, agentId: agent.id }, "running")
        await notice
        return { sandbox: bound, fresh, profile }
      }
      // The first attach of an open is `claude`. A later one follows the
      // output of a command of `claude` (live-output.ts).
      let attached = false
      const container: RunContainer = {
        attach: (command, attachOptions) => {
          const child = sandbox.attach(
            run.id,
            [...prepareHome, ...command],
            attachOptions,
          )
          if (!attached) {
            attached = true
            deps.streamLine?.(run.id, { type: "sandbox", state: "running" })
          }
          return child
        },
        proxyEnv: model.env,
        branch: row.branch,
        repository,
        network,
        limits,
        checkSteps: profile.check.map((step) => step.name),
        pullRequest: row.pullRequest,
        onSession: (sessionId) => setWorkspaceSession(db, run.id, sessionId),
      }
      const current = await getWorkspace(db, run.id)
      await notice
      return {
        sandbox: bound,
        fresh,
        profile,
        container,
        sessionId:
          !newVolume && isSessionId(current?.sessionId)
            ? current.sessionId
            : null,
      }
    },

    async pause(runId, agent) {
      if (sandbox !== undefined && agent.workspace !== undefined) {
        let stopped = false
        const memory = await readMemory(runId)
        await quietly(
          `The stop of the sandbox of the run ${runId}`,
          async () => {
            await sandbox.stop(runId)
            stopped = true
          },
        )
        if (stopped) {
          await keepMemory(runId, memory)
          await writeState({ id: runId, agentId: agent.id }, "stopped")
        }
        if (egress !== undefined) {
          await quietly(`The stop of the proxy of the run ${runId}`, () =>
            egress.stop(runId),
          )
        }
      }
      // The agent can change while the run waits, so the close does not ask
      // it. A run with no proxy has nothing to close.
      await closeModel(runId)
    },

    async end(runId) {
      if (sandbox === undefined) return false
      let kept = false
      await quietly(
        `The end of the workspace of the run ${runId}`,
        async () => {
          const row = await getWorkspace(db, runId)
          if (row === null || row.state !== "live") return
          const memory = await readMemory(runId)
          // A succeeded run keeps its volume too: a follow-up goes on in a
          // copy of it (interactive session 5.2).
          await sandbox.removeContainer(runId)
          await keepMemory(runId, memory)
          // The log goes with the folder of the proxy. It holds each line of
          // the run, also from before a pause, so it is read once, here.
          await recordRefusedHosts(runId)
          // After the sandbox: its container mounts the folder of the proxy.
          await egress?.remove(runId)
          await keepWorkspace(
            db,
            runId,
            new Date(now().getTime() + keepDays * dayMs),
          )
          kept = true
        },
      )
      // After the sandbox: its container mounts the folder of the socket.
      // Also for a run whose open failed before its row, as the proxy opens
      // first. A run with no open socket is no error.
      await closeModel(runId)
      return kept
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
          `The kill of the commands of the run ${runId} failed: ${describeError(error)}`,
        )
      }
    },
  }
}

// `claude` keeps its home and its config in the volume (M4 6.12). A new
// volume has neither folder.
const prepareHome = [
  "sh",
  "-c",
  `mkdir -p ${CLAUDE_HOME} ${CLAUDE_CONFIG_DIR} && exec "$0" "$@"`,
]

async function copyVolume(
  sandbox: Sandbox,
  fromRunId: string,
  to: { id: string; ticket?: RunTicket | null },
  image: string,
): Promise<void> {
  try {
    await sandbox.copyVolume(fromRunId, to.id, image)
  } catch (error) {
    if (error instanceof SandboxError && error.code === "no_sandbox") {
      // A ticket retries fresh, with a new clone (retry from a workspace
      // spec 4.1).
      throw new Error(
        `The volume of the failed run is gone, so its work cannot be copied. ${
          to.ticket == null ? "Retry it from the start." : "Retry it fresh."
        }`,
        { cause: error },
      )
    }
    throw error
  }
}

// With a time limit, so a hung Podman fails the start and does not hold it.
async function hasVolume(sandbox: Sandbox, runId: string): Promise<boolean> {
  return (await sandbox.list({ timeLimitMs: LIST_LIMIT_MS })).some(
    (entry) => entry.kind === "volume" && entry.runId === runId,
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
