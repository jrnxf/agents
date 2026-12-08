// The skill lists of the interactive session (spec 5.4, 6.1). The list of a
// run is the list at the base commit of its chat. The list of an agent, for
// the start dialog, is the list at the head of the default branch. The
// service keeps the list of a live run in memory, for the slash rule of each
// steer. Each list also holds the skills of the agent project that the agent
// names (decision 0004), as `shared:<name>`, after the skills of the
// repository.

import { getRun } from "../db/runs"
import { getWorkspace } from "../db/workspaces"
import { remember } from "../remember"
import { MissingCommitError, type Mirrors } from "../repo/mirror"
import { pluginName } from "./agent-skills"
import { isTerminalState } from "./lifecycle"

import type { Db } from "../db/pool"
import type { Agent } from "../define"
import type { Registry } from "../registry"
import type { Skill } from "../repo/skills"

/** A skill of a list, with where it comes from. */
export type ListedSkill = Skill & { source: "repository" | "agent" }

/**
 * Why a list holds skills of the repository or not. `listed`: they were read
 * at `commit`. `at_start`: the agent has no fixed repository, and a run gets
 * one at its start. `no_repository`: the run has no repository. `no_mirror`:
 * the service has no mirror, so it reads no repository. With each reason but
 * `listed`, the commit is null and the list holds only the skills of the
 * agent.
 */
export type RepositorySkills =
  | "listed"
  | "at_start"
  | "no_repository"
  | "no_mirror"

export type SkillList =
  | { commit: string; repositorySkills: "listed"; skills: ListedSkill[] }
  | {
      commit: null
      repositorySkills: Exclude<RepositorySkills, "listed">
      skills: ListedSkill[]
    }

export type SkillListFailure =
  | "not_found"
  | "no_workspace"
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
  /**
   * The names of the skills of the agent alone. The slash rule uses them
   * when the list of the repository could not be read, as they do not come
   * from the mirror.
   */
  ofAgentOnly(agentId: string): ReadonlySet<string>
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

// The agent and its workspace come first, in the list of an agent and of a
// run alike. A removed agent, or one with no workspace, has no list.
function workspaceOf(
  agent: Agent | undefined,
  id: string,
): NonNullable<Agent["workspace"]> {
  if (agent === undefined) {
    throw new SkillListError("not_found", `No agent with id "${id}".`)
  }
  if (agent.workspace === undefined) {
    throw new SkillListError(
      "no_workspace",
      `The agent "${id}" has no workspace, so it has no skills.`,
    )
  }
  return agent.workspace
}

export function createSkillLists(deps: {
  db: Db
  registry: Pick<Registry, "getAgent" | "agentSkills">
  mirrors?: Mirrors
  log?: (message: string) => void
}): SkillLists {
  const { db, registry, mirrors, log = () => undefined } = deps
  const live = new Map<string, SkillList>()
  // The live runs whose list `open` could not read: their agent and
  // repository.
  const unread = new Map<string, { agentId: string; repository: string }>()

  // The skills of the repository, then the skills of the agent. A skill of
  // the agent with `user-invocable: false` loads, but no slash calls it, so
  // the list leaves it out, as it does for a skill of the repository.
  const skillsOfAgent = (agentId: string): ListedSkill[] =>
    (registry.agentSkills?.(agentId) ?? [])
      .filter((skill) => skill.userInvocable)
      .map((skill) => ({
        name: `${pluginName}:${skill.name}`,
        description: skill.description,
        source: "agent" as const,
      }))

  function listOf(
    agentId: string,
    commit: string,
    repository: readonly Skill[],
  ): SkillList {
    return {
      commit,
      repositorySkills: "listed",
      skills: [
        ...repository.map(({ name, description }) => ({
          name,
          description,
          source: "repository" as const,
        })),
        ...skillsOfAgent(agentId),
      ],
    }
  }

  // The list of an agent whose repository skills cannot be read.
  const agentOnly = (
    agentId: string,
    reason: Exclude<RepositorySkills, "listed">,
  ): SkillList => ({
    commit: null,
    repositorySkills: reason,
    skills: skillsOfAgent(agentId),
  })
  const agentNames = (agentId: string) =>
    namesOf(agentOnly(agentId, "no_mirror"))

  // The list of a run at its base commit, within `ms`.
  async function readRun(
    runId: string,
    agentId: string,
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
    return listOf(agentId, commit, skills)
  }

  // Keeps the list of a run whose open could not read it, unless its
  // stream ended or opened again during the read.
  function keepLate(runId: string, repository: string, list: SkillList) {
    if (unread.get(runId)?.repository !== repository) return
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
      const workspace = workspaceOf(registry.getAgent(agentId), agentId)
      if (mirrors === undefined) return agentOnly(agentId, "no_mirror")
      const repository = workspace.repository
      // An agent with no fixed repository gets its repository at the start
      // of each run (M4 6.15), so before a run it has only its own skills.
      if (repository === undefined) return agentOnly(agentId, "at_start")
      return forRoute(async () => {
        const commit = await headOf(repository)
        return listOf(
          agentId,
          commit,
          await atCommit(`${repository}@${commit}`),
        )
      })
    },

    async ofRun(runId) {
      const kept = live.get(runId)
      if (kept !== undefined) return kept
      const run = await getRun(db, runId)
      if (run === null) {
        throw new SkillListError("not_found", `No run with id "${runId}".`)
      }
      const agent = registry.getAgent(run.agentId)
      const row = await getWorkspace(db, runId)
      // A removed agent keeps the list of the runs that had a workspace, so
      // their transcripts keep the skill chips. The row has the repository.
      const workspace =
        agent === undefined && row !== null
          ? undefined
          : workspaceOf(agent, run.agentId)
      // As at the open: with no mirror, or no repository, the skills of the
      // agent are the whole list, also after the end of the run.
      if (mirrors === undefined) return agentOnly(run.agentId, "no_mirror")
      // The repository of the run, not of its agent (M4 6.15).
      const repository =
        row?.repository ?? run.repository ?? workspace?.repository
      if (repository === undefined) {
        // The open of the workspace picks the repository of the run, or
        // fails the run. So until the run ends, the repository can come.
        if (!isTerminalState(run.state)) {
          throw new SkillListError(
            "no_repository",
            "The run has no repository yet.",
          )
        }
        return agentOnly(run.agentId, "no_repository")
      }
      const commit = row?.baseCommit ?? null
      if (commit === null) {
        throw new SkillListError("no_commit", "The run has no base commit yet.")
      }
      const list = await forRoute(async () =>
        listOf(run.agentId, commit, await atCommit(`${repository}@${commit}`)),
      )
      // The open of the run could not read the list, and the read works now.
      keepLate(runId, repository, list)
      return list
    },

    async open(runId, agent) {
      live.delete(runId)
      unread.delete(runId)
      if (agent.workspace === undefined) return none
      // The open of the workspace wrote the repository of the run. A row
      // copied from before that record has none, as ofRun reads it.
      const repository =
        (await getWorkspace(db, runId))?.repository ??
        (await getRun(db, runId))?.repository ??
        agent.workspace.repository
      // With no mirror, or no repository, the skills of the agent are the
      // whole list.
      if (mirrors === undefined || repository === undefined) {
        const list = agentOnly(
          agent.id,
          mirrors === undefined ? "no_mirror" : "no_repository",
        )
        live.set(runId, list)
        return namesOf(list)
      }
      try {
        const list = await readRun(runId, agent.id, repository, OPEN_WAIT_MS)
        live.set(runId, list)
        return namesOf(list)
      } catch (error) {
        log(
          `The skills of the run ${runId} could not be read, so each leading "/" is sent as text: ${describe(error)}`,
        )
        unread.set(runId, { agentId: agent.id, repository })
        return null
      }
    },

    async names(runId) {
      const kept = live.get(runId)
      if (kept !== undefined) return namesOf(kept)
      const pending = unread.get(runId)
      if (pending === undefined) return none
      const { agentId, repository } = pending
      try {
        keepLate(
          runId,
          repository,
          await readRun(runId, agentId, repository, STEER_WAIT_MS),
        )
      } catch {
        // The open logged the first failure of this list.
      }
      const late = live.get(runId)
      return late === undefined ? agentNames(agentId) : namesOf(late)
    },

    ofAgentOnly: (agentId) => agentNames(agentId),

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
