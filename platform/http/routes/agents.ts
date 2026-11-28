import type { Agent, AgentEntry, Trigger } from "@/platform/define"
import type { Registry } from "@/platform/registry"

import type {
  AgentListResponse,
  AgentResponse,
  ApiAgentEntry,
  ApiTrigger,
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

function toApiAgent(agent: Agent): ApiAgentEntry {
  // Named fields only, so a later field of the definition (a function, a
  // schema) cannot leak into a response by accident.
  const shared = {
    kind: "agent" as const,
    id: agent.id,
    description: agent.description,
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

export function toApiEntry(entry: AgentEntry): ApiAgentEntry {
  return entry.kind === "agent"
    ? toApiAgent(entry)
    : {
        kind: "placeholder",
        id: entry.id,
        description: entry.description,
        order: entry.order,
      }
}

export function agentRoutes(deps: { registry: Registry }): Route[] {
  return [
    {
      method: "GET",
      path: "/api/agents",
      handler: () => {
        const body: AgentListResponse = {
          agents: deps.registry.list().map(toApiEntry),
        }
        return json(body)
      },
    },
    {
      method: "GET",
      path: "/api/agents/:id",
      handler: ({ params }) => {
        const entry = deps.registry.get(params.id ?? "")
        if (!entry) {
          throw new HttpError(
            404,
            "not_found",
            `No agent with id "${params.id}".`
          )
        }
        const body: AgentResponse = toApiEntry(entry)
        return json(body)
      },
    },
  ]
}
