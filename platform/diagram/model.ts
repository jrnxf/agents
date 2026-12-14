import { z } from "zod"

import { askNote, type DiagramModel, type DiagramRow } from "./types"

import type { Agent, AgentEntry } from "../define/agent"
import type { Trigger } from "../define/triggers"

// The row of a trigger. Its ref is the trigger kind. A tickets trigger that
// names repositories adds them, so a trace can tell the two apart.
function triggerRow(t: Trigger): DiagramRow {
  switch (t.kind) {
    case "manual":
      return {
        key: "manual",
        text: t.input?.label ?? "start",
        note: t.input?.required === false ? "optional" : undefined,
        ref: "manual",
      }
    case "schedule":
      return {
        key: "cron",
        text: `${t.cron} ${t.timeZone}`,
        note: `catch up ${t.catchUp}`,
        ref: "schedule",
      }
    case "webhook":
      if (t.issueLabel) {
        return { key: "label", text: t.issueLabel.label, ref: "webhook" }
      }
      return { key: "webhook", text: t.source ?? "default", ref: "webhook" }
    case "tickets":
      return {
        key: "tickets",
        text: t.label,
        note:
          (t.repositories ? t.repositories.join(", ") : "every repo") +
          (t.openPullRequestsWithoutCard.length > 0
            ? " · PRs with no card"
            : ""),
        ref: t.repositories ? `tickets:${t.repositories.join(",")}` : "tickets",
      }
    case "reminder":
      return { key: "reminder", text: "reminder", ref: "reminder" }
    case "finding":
      return {
        key: "finding",
        text: `${t.kinds.join(", ")} at ${t.atCount}`,
        note: t.repositories ? t.repositories.join(", ") : "every repo",
        ref: "finding",
      }
  }
}

type Outcome = { label: string; notify?: boolean; handoff: boolean }

// The labels of the result, from the enum of its `label` field. A sample
// parse of each label says if it notifies and if it offers the handoff.
function outcomes(agent: Agent): Outcome[] {
  const result = agent.result
  if (!result) return []
  const schema = z.toJSONSchema(result, { io: "input" }) as {
    properties?: Record<string, { enum?: string[] }>
  }
  const props = schema.properties ?? {}
  return (props.label?.enum ?? []).map((label) => {
    const parsed = result.safeParse({
      sentence: "sample",
      label,
      notify: false,
      level: props.level?.enum?.[0],
      url: "https://example.com",
      handoff: { task: "sample", repository: "owner/repo" },
    })
    const data = parsed.success ? parsed.data : undefined
    return {
      label,
      notify: "notify" in props ? data?.notify : undefined,
      handoff: Boolean(agent.handoff && "handoff" in props && data?.handoff),
    }
  })
}

/** The diagram of an agent or a placeholder, from its definition. */
export function diagramModel(entry: AgentEntry): DiagramModel {
  if (entry.kind === "placeholder") {
    return {
      kind: "placeholder",
      id: entry.id,
      node: {
        id: "agent",
        tag: "PLACEHOLDER",
        name: entry.id,
        rows: [{ text: "no triggers, tools or results yet" }],
        kind: "dashed",
      },
    }
  }
  const a = entry
  const budget =
    a.pool === "plan"
      ? `$${a.budget.usdPerWeek} a week, then ${a.budget.atBudget}`
      : `$${a.budget.usdPerMonth} a month, then ${a.budget.atBudget}`
  const limits = [
    `${a.limits.maxTurns} turns`,
    `${a.limits.maxMinutes} min`,
    a.limits.maxUsd === undefined ? undefined : `$${a.limits.maxUsd} a run`,
  ]
    .filter(Boolean)
    .join(" · ")

  const reads = a.tools.filter((t) => t.effect === "read")
  const writes = a.tools.filter((t) => t.effect !== "read")
  const results = outcomes(a)
  const handoff = a.handoff

  const nodes: Extract<DiagramModel, { kind: "agent" }>["nodes"] = {
    inputs: {
      id: "inputs",
      tag: "INPUTS",
      rows: a.triggers.map(triggerRow),
      kind: "plain",
    },
    agent: {
      id: "agent",
      tag: a.pool === "plan" ? "AGENT · PLAN" : "AGENT · API",
      name: a.id,
      rows: [
        { key: "model", text: a.model },
        { key: "budget", text: budget },
        { key: "limits", text: limits },
      ],
      kind: "accent",
    },
  }
  if (reads.length > 0) {
    nodes.reads = {
      id: "reads",
      tag: "READS",
      rows: reads.map((t) => ({ text: t.name, ref: t.name })),
      kind: "plain",
    }
  }
  if (a.workspace) {
    nodes.sandbox = {
      id: "sandbox",
      tag: "SANDBOX",
      rows: [
        { key: "image", text: a.workspace.image, ref: "image" },
        {
          key: "network",
          text: String(a.workspace.maxNetwork),
          ref: "network",
        },
        ...a.workspace.models.map((m) => ({
          key: "model",
          text: m,
          ref: `model:${m}`,
        })),
        ...a.workspace.skills.map((k) => ({
          key: "skill",
          text: k,
          ref: `skill:${k}`,
        })),
      ],
      kind: "plain",
    }
  }
  if (results.length > 0) {
    nodes.results = {
      id: "results",
      tag: "RESULTS",
      rows: results.map((o) => ({
        text: o.label,
        note: [
          o.notify === undefined ? undefined : o.notify ? "push" : "quiet",
          o.handoff ? handoff?.label : undefined,
        ]
          .filter(Boolean)
          .join(" · "),
        ref: o.label,
      })),
      kind: "plain",
    }
  }
  if (handoff && results.some((o) => o.handoff)) {
    nodes.handoff = {
      id: "handoff",
      tag: "BUTTON",
      name: handoff.label,
      rows: [{ key: "starts", text: handoff.agent }],
      kind: "dashed",
    }
  }
  if (writes.length > 0) {
    nodes.writes = {
      id: "writes",
      tag: "WRITES",
      rows: writes.map((t) => ({
        text: t.name,
        note: a.policy[t.name] === "ask" ? askNote : undefined,
        ref: t.name,
      })),
      kind: "plain",
    }
  }
  return { kind: "agent", id: a.id, nodes: stripEmpty(nodes) }
}

// JSON drops an undefined field, so a model compares equal before and after
// a trip through the API.
function stripEmpty<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}
