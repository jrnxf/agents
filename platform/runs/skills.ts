// The skill lists of the interactive session (spec 5.4, 6.1). The list of a
// run is the list at the base commit of its chat. The list of an agent, for
// the start dialog, is the list at the head of the default branch. The
// service keeps the list of a live run in memory, for the slash rule of each
// steer.

import { getRun } from "../db/runs"
import { getWorkspace } from "../db/workspaces"
import { remember } from "../remember"
import { MissingCommitError, type Mirrors } from "../repo/mirror"

import type { Db } from "../db/pool"
import type { Agent } from "../define"
import type { Registry } from "../registry"
import type { Skill } from "../repo/skills"

export type SkillList = { commit: string; skills: Skill[] }

export type SkillListFailure =
  | "not_found"
  | "no_repository"
  | "no_commit"
  | "gone"
  | "unavailable"

export class SkillListError extends Error {
  readonly reason: SkillListFailure

  constructor(reason: SkillListFailure, message: string) {
    super(message)
    this.name = "SkillListError"
    this.reason = reason
  }
}

export type SkillLists = {
  /** The list at the head of the default branch of the agent's repository. */
  ofAgent(agentId: string): Promise<SkillList>
  /** The list at the base commit of a run. */
  ofRun(runId: string): Promise<SkillList>
  /**
   * Reads the list of a run that starts a stream, after the open of its
   * workspace, and keeps it until `close`. Returns the names, or null when
   * the list could not be read in time. Never throws.
   */
  open(runId: string, agent: Agent): Promise<ReadonlySet<string> | null>
  /**
   * The names of the list of a live run, for the slash rule of a steer.
   * Empty for any other run. When `open` could not read the list, it reads
   * the list again, as the menu may show it. Empty when that read fails, so
   * the slash rule escapes every `/`. Never throws.
   */
  names(runId: string): Promise<ReadonlySet<string>>
  /** Forgets the list of a run whose stream ended. */
  close(runId: string): void
}

// A list at one commit does not change, so it is read once in this time.
const COMMIT_MS = 10 * 60_000
// The head of a default branch, so a screen that asks again and again makes
// one fetch in this time.
const HEAD_MS = 60_000
// The longest wait of a route for the mirror. The server cuts a quiet
// request at 60 s. A fetch that takes longer goes on, and a later request
// gets its answer.
const ROUTE_WAIT_MS = 45_000
// The longest wait of a run start for its list. A fetch of the head of the
// default branch can hold the turn lock of the mirror.
const OPEN_WAIT_MS = 30_000

// The longest wait of a steer that starts with `/` for a list that its run
// could not read at the open.
const STEER_WAIT_MS = 10_000

const none: ReadonlySet<string> = new Set()

function namesOf(list: SkillList): ReadonlySet<string> {
  return new Set(list.skills.map((skill) => skill.name))
}

export function createSkillLists(deps: {
  db: Db
  registry: Pick<Registry, "getAgent">
  mirrors?: Mirrors
  log?: (message: string) => void
}): SkillLists {
  const { db, registry, mirrors, log = () => undefined } = deps
  const live = new Map<string, SkillList>()
  // The live runs whose list `open` could not read, and their repository.
  const unread = new Map<string, string>()

  // The list of a run at its base commit, within `ms`.
  async function readRun(
    runId: string,
    repository: string,
    ms: number,
  ): Promise<SkillList> {
    const commit = (await getWorkspace(db, runId))?.baseCommit ?? null
    if (commit === null) throw new Error("The run has no base commit.")
    const skills = await within(
      atCommit(`${repository}@${commit}`),
      ms,
      "The repository mirror did not answer in time.",
    )
    return { commit, skills }
  }

  // Keeps the list of a run whose open could not read it, unless its
  // stream ended or opened again during the read.
  function keepLate(runId: string, repository: string, list: SkillList) {
    if (unread.get(runId) !== repository) return
    unread.delete(runId)
    live.set(runId, list)
  }

  const atCommit = remember(async (key: string) => {
    const at = key.lastIndexOf("@")
    const [repository, commit] = [key.slice(0, at), key.slice(at + 1)]
    if (mirrors === undefined) throw new Error("The service has no mirror.")
    return mirrors.skills(repository, commit)
  }, COMMIT_MS)
  const headOf = remember(async (repository: string) => {
    if (mirrors === undefined) throw new Error("The service has no mirror.")
    return mirrors.head(repository)
  }, HEAD_MS)

  const repositoryOf = (agent: Agent | undefined, id: string): string => {
    const repository = agent?.workspace?.repository
    if (repository === undefined) {
      throw new SkillListError(
        "no_repository",
        `The agent "${id}" has no repository.`,
      )
    }
    return repository
  }

  // A route waits for the mirror for a limited time only.
  async function forRoute<T>(read: () => Promise<T>): Promise<T> {
    if (mirrors === undefined) {
      throw new SkillListError("unavailable", "The service has no mirror.")
    }
    return within(
      read().catch((error: unknown) => {
        if (error instanceof MissingCommitError) {
          throw new SkillListError(
            "gone",
            "The mirror no longer holds the base commit of the run.",
          )
        }
        log(`A skill list failed: ${describe(error)}`)
        throw new SkillListError(
          "unavailable",
          "The skills of the repository could not be read.",
        )
      }),
      ROUTE_WAIT_MS,
      "The repository mirror did not answer in time. Try again soon.",
    )
  }

  return {
    async ofAgent(agentId) {
      const repository = repositoryOf(registry.getAgent(agentId), agentId)
      return forRoute(async () => {
        const commit = await headOf(repository)
        return { commit, skills: await atCommit(`${repository}@${commit}`) }
      })
    },

    async ofRun(runId) {
      const kept = live.get(runId)
      if (kept !== undefined) return kept
      const run = await getRun(db, runId)
      if (run === null) {
        throw new SkillListError("not_found", `No run with id "${runId}".`)
      }
      // The repository of the run, not of its agent (M4 6.15).
      const row = await getWorkspace(db, runId)
      const repository =
        row?.repository ??
        run.repository ??
        repositoryOf(registry.getAgent(run.agentId), run.agentId)
      const commit = row?.baseCommit ?? null
      if (commit === null) {
        throw new SkillListError("no_commit", "The run has no base commit yet.")
      }
      const list = await forRoute(async () => ({
        commit,
        skills: await atCommit(`${repository}@${commit}`),
      }))
      // The open of the run could not read the list, and the read works now.
      keepLate(runId, repository, list)
      return list
    },

    async open(runId, agent) {
      live.delete(runId)
      unread.delete(runId)
      if (agent.workspace === undefined || mirrors === undefined) return none
      // The open of the workspace wrote the repository of the run.
      const repository =
        (await getWorkspace(db, runId))?.repository ??
        agent.workspace.repository
      if (repository === undefined) return none
      try {
        const list = await readRun(runId, repository, OPEN_WAIT_MS)
        live.set(runId, list)
        return namesOf(list)
      } catch (error) {
        log(
          `The skills of the run ${runId} could not be read, so each leading "/" is sent as text: ${describe(error)}`,
        )
        unread.set(runId, repository)
        return null
      }
    },

    async names(runId) {
      const kept = live.get(runId)
      if (kept !== undefined) return namesOf(kept)
      const repository = unread.get(runId)
      if (repository === undefined) return none
      try {
        keepLate(
          runId,
          repository,
          await readRun(runId, repository, STEER_WAIT_MS),
        )
      } catch {
        // The open logged the first failure of this list.
      }
      const late = live.get(runId)
      return late === undefined ? none : namesOf(late)
    },

    close(runId) {
      live.delete(runId)
      unread.delete(runId)
    },
  }
}

// The answer of `read`, or an "unavailable" failure after `ms`.
async function within<T>(
  read: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  const timer = Promise.withResolvers<never>()
  const handle = setTimeout(
    () => timer.reject(new SkillListError("unavailable", message)),
    ms,
  )
  try {
    return await Promise.race([read, timer.promise])
  } finally {
    clearTimeout(handle)
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
