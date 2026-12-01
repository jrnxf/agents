import { z } from "zod"

import type { Agent, ManualTrigger } from "@/platform/define"
import type { Registry } from "@/platform/registry"

import {
  listAllMissedSlots,
  listMissedSlots,
  type MissedSlots,
} from "../../db/triggers"
import {
  countAllRunsByState,
  countRunsByState,
  getRunWithSteps,
  listAllRuns,
  listRetries,
  listRuns,
  type AllRunsCursor,
  type RunRecord,
  type TriggerKind,
  type StepRecord,
} from "../../db/runs"
import type { Db } from "../../db/pool"
import { buildFeed, emptyCounts, parseFeedFilter } from "../../runs/feed"
import { RunRejectedError, type Executor } from "../../runs/executor"
import type {
  AllRunsResponse,
  ApiMissedSlots,
  ApiRun,
  ApiStep,
  RunDetailResponse,
  RunListResponse,
  RunResponse,
} from "../api-types"
import { HttpError, json, type Route } from "../router"
import { toolOutputFormat } from "../tool-output"
import type { RunExtras } from "./run-extras"

// A manual input is one line or one paragraph of text. The limit keeps one
// request from storing a large body in the run record.
const maxInputLength = 10_000

// The run number is an integer column.
const maxRunNumber = 2_147_483_647

const inputField = z.string()
const startBody = z.strictObject({
  agentId: z.string().min(1),
  input: inputField.optional(),
})

export const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function toApiRun(run: RunRecord): ApiRun {
  // Named fields only. The session and the mapper state stay on the server.
  return {
    id: run.id,
    agentId: run.agentId,
    number: run.number,
    state: run.state,
    trigger: run.trigger,
    retryOf: run.retryOf,
    input: run.input,
    title: run.title,
    pool: run.pool,
    resultSentence: run.resultSentence,
    foldLabel: run.foldLabel,
    // `createRunExtras` fills these two for a list and for a detail.
    resultUrl: null,
    workspace: null,
    failedStep: run.failedStep,
    failureMessage: run.failureMessage,
    failureKind: run.failureKind,
    failureDetail: run.failureDetail,
    costUsd: run.costUsd,
    tokens: { ...run.tokens },
    createdAt: run.createdAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    endedAt: run.endedAt?.toISOString() ?? null,
  }
}

function toApiMissed(entry: MissedSlots): ApiMissedSlots {
  return {
    id: entry.id,
    agentId: entry.agentId,
    cause: entry.cause,
    from: entry.from.toISOString(),
    to: entry.to.toISOString(),
    slotCount: entry.slotCount,
    firstSlot: entry.firstSlot,
    lastSlot: entry.lastSlot,
  }
}

function toApiStep(step: StepRecord, agent: Agent | undefined): ApiStep {
  return {
    step: step.step,
    kind: step.kind,
    status: step.status,
    toolName: step.toolName,
    toolUseId: step.toolUseId,
    output:
      step.kind === "tool"
        ? toolOutputFormat(agent, step.toolName ?? "")
        : null,
    durationMs: step.durationMs,
    tokens: step.tokens && { ...step.tokens },
    costUsd: step.costUsd,
  }
}

// The input is 10 000 characters at most. At 4 bytes for a character, and with
// JSON escapes, that is about 60 KB, so 64 KiB leaves room and no more.
export const maxBodyBytes = 64 * 1024

function tooLarge(limit: number): HttpError {
  return new HttpError(
    413,
    "payload_too_large",
    `The body is larger than ${limit} bytes.`
  )
}

// Refuses early on the declared length, and counts the bytes of a body that
// has no length, so a large body is never held in memory.
export async function readRawBody(
  request: Request,
  limit = maxBodyBytes
): Promise<Uint8Array> {
  const declared = request.headers.get("content-length")
  if (declared !== null && Number(declared) > limit) throw tooLarge(limit)
  const chunks: Uint8Array[] = []
  let size = 0
  if (request.body !== null) {
    const reader = request.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw tooLarge(limit)
      }
      chunks.push(value)
    }
  }
  return Buffer.concat(chunks)
}

export async function readBody(
  request: Request,
  limit = maxBodyBytes
): Promise<unknown> {
  const text = new TextDecoder().decode(await readRawBody(request, limit))
  if (text.trim() === "") return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, "bad_request", "The body is not valid JSON.")
  }
}

export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  const where = issue?.path.length ? ` (${issue.path.join(".")})` : ""
  throw new HttpError(
    400,
    "bad_request",
    `The body is not valid${where}: ${issue?.message ?? "check the fields"}.`
  )
}

function manualTrigger(agent: Agent): ManualTrigger {
  const trigger = agent.triggers.find(
    (item): item is ManualTrigger => item.kind === "manual"
  )
  if (trigger === undefined) {
    throw new HttpError(
      400,
      "bad_request",
      `The agent "${agent.id}" has no manual trigger.`
    )
  }
  return trigger
}

// The input of the manual trigger, as the text that the run stores.
function checkInput(trigger: ManualTrigger, input: string | undefined) {
  const text = input?.trim() ?? ""
  if (text.length > maxInputLength) {
    throw new HttpError(
      400,
      "bad_request",
      `The input is longer than ${maxInputLength} characters.`
    )
  }
  if (trigger.input === undefined) {
    if (text !== "") {
      throw new HttpError(
        400,
        "bad_request",
        "This agent takes no input for a manual run."
      )
    }
    return undefined
  }
  if (text === "" && trigger.input.required) {
    throw new HttpError(
      400,
      "bad_request",
      `The input "${trigger.input.label}" is required.`
    )
  }
  return text === "" ? undefined : text
}

function positiveInteger(name: string, value: string | null, max: number) {
  if (value === null) return undefined
  const number = Number(value)
  if (!/^\d+$/.test(value) || number < 1 || number > max) {
    throw new HttpError(
      400,
      "bad_request",
      `The query "${name}" must be a whole number from 1 to ${max}.`
    )
  }
  return number
}

const triggerKinds: readonly TriggerKind[] = [
  "schedule",
  "webhook",
  "manual",
  "retry",
]

// The cursor is `<ms>_<run id>`: the time and the id of the last run of the
// page before.
function parseCursor(value: string | null): AllRunsCursor | undefined {
  if (value === null) return undefined
  const match = /^(\d{1,15})_([0-9a-f-]{36})$/i.exec(value)
  if (match === null || !uuidPattern.test(match[2] ?? "")) {
    throw new HttpError(
      400,
      "bad_request",
      'The query "before" is not a cursor of this list.'
    )
  }
  return { ms: Number(match[1]), id: match[2] ?? "" }
}

function parseFilterQuery(url: URL) {
  const filter = parseFeedFilter(url.searchParams.get("filter"))
  if (filter === null) {
    throw new HttpError(
      400,
      "bad_request",
      'The query "filter" must be all, queued, running, waiting, succeeded, failed, cancelled or missed.'
    )
  }
  return filter
}

export function runRoutes(deps: {
  registry: Registry
  db: Db
  executor: Executor
  /** Adds the result link and the workspace of each run. */
  runExtras: RunExtras
}): Route[] {
  async function start(
    agentId: string,
    input: string | undefined
  ): Promise<Response> {
    const entry = deps.registry.get(agentId)
    if (entry === undefined) {
      throw new HttpError(404, "not_found", `No agent with id "${agentId}".`)
    }
    // The request is well formed, but this agent cannot take a run yet.
    if (entry.kind !== "agent") {
      throw new HttpError(
        409,
        "conflict",
        `The agent "${agentId}" is a placeholder and cannot run yet.`
      )
    }
    const text = checkInput(manualTrigger(entry), input)
    try {
      const run = await deps.executor.submit({
        agentId,
        trigger: { kind: "manual" },
        input: text,
      })
      const body: RunResponse = { run: toApiRun(run) }
      return json(body, { status: 201 })
    } catch (error) {
      // The registry check above makes this a race at most.
      if (error instanceof RunRejectedError) {
        throw new HttpError(
          error.reason === "unknown_agent"
            ? 404
            : error.reason === "closed"
              ? 503
              : 409,
          error.reason === "unknown_agent"
            ? "not_found"
            : error.reason === "closed"
              ? "unavailable"
              : "conflict",
          error.message
        )
      }
      throw error
    }
  }

  return [
    {
      method: "POST",
      path: "/api/runs",
      handler: async ({ request }) => {
        const body = parseBody(startBody, await readBody(request))
        return start(body.agentId, body.input)
      },
    },
    {
      method: "GET",
      path: "/api/runs",
      handler: async ({ url }) => {
        const limit = positiveInteger(
          "limit",
          url.searchParams.get("limit"),
          200
        )
        const before = parseCursor(url.searchParams.get("before"))
        const filter = parseFilterQuery(url)
        const agentId = url.searchParams.get("agent") ?? undefined
        if (agentId !== undefined && deps.registry.get(agentId) === undefined) {
          throw new HttpError(
            404,
            "not_found",
            `No agent with id "${agentId}".`
          )
        }
        const triggerQuery = url.searchParams.get("trigger")
        const trigger =
          triggerQuery === null
            ? undefined
            : triggerKinds.find((kind) => kind === triggerQuery)
        if (triggerQuery !== null && trigger === undefined) {
          throw new HttpError(
            400,
            "bad_request",
            'The query "trigger" must be schedule, webhook, manual or retry.'
          )
        }
        const page = await listAllRuns(deps.db, {
          agentId,
          trigger,
          limit,
          before,
        })
        // A missed slot is a slot of a schedule, so another trigger hides it.
        const allMissed =
          trigger === undefined || trigger === "schedule"
            ? (await listAllMissedSlots(deps.db, agentId)).map(toApiMissed)
            : []
        const missed = before === undefined ? allMissed : []
        const runs = await deps.runExtras(page.runs)
        const states = await countAllRunsByState(deps.db, { agentId, trigger })
        const counts = {
          ...emptyCounts(),
          ...states,
          all: Object.values(states).reduce((sum, n) => sum + n, 0),
          missed: allMissed.length,
        }
        const feed = buildFeed({
          runs,
          missed,
          filter,
          counts,
          queuedReasonOf: (id) => deps.executor.holdReason(id),
        })
        const body: AllRunsResponse = {
          runs,
          nextCursor: page.nextCursor
            ? `${page.nextCursor.ms}_${page.nextCursor.id}`
            : null,
          missed,
          feed: feed.entries,
          counts: feed.counts,
        }
        return json(body)
      },
    },
    {
      method: "GET",
      path: "/api/runs/:id",
      handler: async ({ params }) => {
        const id = params.id ?? ""
        const found = uuidPattern.test(id)
          ? await getRunWithSteps(deps.db, id)
          : null
        if (found === null) {
          throw new HttpError(404, "not_found", `No run with id "${id}".`)
        }
        const [run] = await deps.runExtras([found.run])
        const body: RunDetailResponse = {
          run: run ?? toApiRun(found.run),
          steps: found.steps.map((step) =>
            toApiStep(step, deps.registry.getAgent(found.run.agentId))
          ),
          retries: await listRetries(deps.db, id),
        }
        return json(body)
      },
    },
    {
      method: "GET",
      path: "/api/agents/:id/runs",
      handler: async ({ params, url }) => {
        const id = params.id ?? ""
        if (deps.registry.get(id) === undefined) {
          throw new HttpError(404, "not_found", `No agent with id "${id}".`)
        }
        const limit = positiveInteger(
          "limit",
          url.searchParams.get("limit"),
          200
        )
        const before = positiveInteger(
          "before",
          url.searchParams.get("before"),
          maxRunNumber
        )
        const filter = parseFilterQuery(url)
        const page = await listRuns(deps.db, id, { limit, before })
        const allMissed = (await listMissedSlots(deps.db, id)).map(toApiMissed)
        // The missed entries show on the first page only.
        const missed = before === undefined ? allMissed : []
        const runs = await deps.runExtras(page.runs)
        // The counts cover all runs of the agent, not this page.
        const states = await countRunsByState(deps.db, id)
        const counts = {
          ...emptyCounts(),
          ...states,
          all: Object.values(states).reduce((sum, n) => sum + n, 0),
          missed: allMissed.length,
        }
        const feed = buildFeed({
          runs,
          missed,
          filter,
          counts,
          queuedReasonOf: (id) => deps.executor.holdReason(id),
        })
        const body: RunListResponse = {
          runs,
          nextCursor: page.nextCursor,
          missed,
          feed: feed.entries,
          counts: feed.counts,
        }
        return json(body)
      },
    },
  ]
}
