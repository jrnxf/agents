import type { Agent, AgentEntry, Trigger } from "@/platform/define"
import type { Registry } from "@/platform/registry"

import { listStore } from "../../db/store"
import type { Db } from "../../db/pool"

import type {
  AgentListResponse,
  AgentSourceResponse,
  AgentResponse,
  ApiAgentEntry,
  ApiTrigger,
  StoreResponse,
} from "../api-types"
import { HttpError, json, type Route } from "../router"

function toApiTrigger(trigger: Trigger): ApiTrigger {
  switch (trigger.kind) {
    case "schedule":
      return {
        kind: "schedule",
        cron: trigger.cron,
        timeZone: trigger.timeZone,
        catchUp: trigger.catchUp,
        catchUpMs: trigger.catchUpMs,
      }
    case "webhook":
      return {
        kind: "webhook",
        signatureHeader: trigger.signatureHeader,
        deliveryIdHeader: trigger.deliveryIdHeader,
        checksInput: trigger.input !== undefined,
      }
    case "manual":
      return {
        kind: "manual",
        input: trigger.input ? { ...trigger.input } : null,
      }
  }
}

function toApiAgent(agent: Agent, file: string): ApiAgentEntry {
  // Named fields only, so a later field of the definition (a function, a
  // schema) cannot leak into a response by accident.
  const shared = {
    kind: "agent" as const,
    id: agent.id,
    description: agent.description,
    file,
    model: agent.model,
    triggers: agent.triggers.map(toApiTrigger),
    tools: agent.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      effect: tool.effect,
    })),
    policy: { ...agent.policy },
    limits: { maxTurns: agent.limits.maxTurns },
  }
  return agent.pool === "plan"
    ? { ...shared, pool: "plan", budget: { ...agent.budget } }
    : { ...shared, pool: "api", budget: { ...agent.budget } }
}

export function toApiEntry(entry: AgentEntry, file: string): ApiAgentEntry {
  return entry.kind === "agent"
    ? toApiAgent(entry, file)
    : {
        kind: "placeholder",
        id: entry.id,
        description: entry.description,
        file,
        order: entry.order,
      }
}

export function agentRoutes(deps: { registry: Registry; db: Db }): Route[] {
  const toApi = (entry: AgentEntry) =>
    toApiEntry(entry, deps.registry.source(entry.id)?.path ?? "")
  const find = (id: string | undefined) => {
    const entry = deps.registry.get(id ?? "")
    if (!entry) {
      throw new HttpError(404, "not_found", `No agent with id "${id}".`)
    }
    return entry
  }
  return [
    {
      method: "GET",
      path: "/api/agents",
      handler: () => {
        const body: AgentListResponse = {
          agents: deps.registry.list().map(toApi),
        }
        return json(body)
      },
    },
    {
      method: "GET",
      path: "/api/agents/:id",
      handler: ({ params }) => {
        const body: AgentResponse = toApi(find(params.id))
        return json(body)
      },
    },
    {
      // Serves only the file the registry loaded for this id. The path never
      // comes from the request.
      method: "GET",
      path: "/api/agents/:id/source",
      handler: ({ params }) => {
        const entry = find(params.id)
        const source = deps.registry.source(entry.id)
        if (!source) {
          throw new HttpError(404, "not_found", "The agent has no source.")
        }
        const body: AgentSourceResponse = {
          path: source.path,
          language: "typescript",
          text: source.text,
        }
        return json(body)
      },
    },
    {
      // Only the store of the agent in the path. A placeholder has none.
      method: "GET",
      path: "/api/agents/:id/store",
      handler: async ({ params }) => {
        const entry = find(params.id)
        const entries = await listStore(deps.db, entry.id)
        const body: StoreResponse = {
          entries: entries.map((stored) => ({
            key: stored.key,
            value: stored.value,
            updatedAt: stored.updatedAt.toISOString(),
          })),
        }
        return json(body)
      },
    },
  ]
}
