import { z } from "zod"

import type { Agent, ManualTrigger } from "@/platform/define"
import type { Registry } from "@/platform/registry"

import {
  getRunWithSteps,
  listRuns,
  type RunRecord,
  type StepRecord,
} from "../../db/runs"
import type { Db } from "../../db/pool"
import { RunRejectedError, type Executor } from "../../runs/executor"
import type {
  ApiRun,
  ApiStep,
  RunDetailResponse,
  RunListResponse,
  RunResponse,
} from "../api-types"
import { HttpError, json, type Route } from "../router"

// A manual input is one line or one paragraph of text. The limit keeps one
// request from storing a large body in the run record.
const maxInputLength = 10_000

// The run number is an integer column.
const maxRunNumber = 2_147_483_647

const inputField = z.string()
const startBody = z.strictObject({ input: inputField.optional() })
const startBodyWithAgent = z.strictObject({
  agentId: z.string().min(1),
  input: inputField.optional(),
})

export const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function toApiRun(run: RunRecord): ApiRun {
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
    failedStep: run.failedStep,
    failureMessage: run.failureMessage,
    costUsd: run.costUsd,
    tokens: { ...run.tokens },
    createdAt: run.createdAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    endedAt: run.endedAt?.toISOString() ?? null,
  }
}

function toApiStep(step: StepRecord): ApiStep {
  return {
    step: step.step,
    kind: step.kind,
    status: step.status,
    toolName: step.toolName,
    toolUseId: step.toolUseId,
    durationMs: step.durationMs,
    tokens: step.tokens && { ...step.tokens },
    costUsd: step.costUsd,
  }
}

async function readBody(request: Request): Promise<unknown> {
  const text = await request.text()
  if (text.trim() === "") return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, "bad_request", "The body is not valid JSON.")
  }
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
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

export function runRoutes(deps: {
  registry: Registry
  db: Db
  executor: Executor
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
          error.reason === "unknown_agent" ? 404 : 409,
          error.reason === "unknown_agent" ? "not_found" : "conflict",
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
        const body = parseBody(startBodyWithAgent, await readBody(request))
        return start(body.agentId, body.input)
      },
    },
    {
      method: "POST",
      path: "/api/agents/:id/runs",
      handler: async ({ request, params }) => {
        const body = parseBody(startBody, await readBody(request))
        return start(params.id ?? "", body.input)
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
        const body: RunDetailResponse = {
          run: toApiRun(found.run),
          steps: found.steps.map(toApiStep),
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
        const page = await listRuns(deps.db, id, { limit, before })
        const body: RunListResponse = {
          runs: page.runs.map(toApiRun),
          nextCursor: page.nextCursor,
        }
        return json(body)
      },
    },
  ]
}
