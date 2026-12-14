// The path that one run took through the diagram of its agent, step by step.
// It is pure: the console plays it, and a test reads it.
//
// It lights only what the run's own record shows: its trigger, the tools
// of its steps, its workspace and model, its result label and its handoff.
// The skills of the sandbox are not in the record, so no skill row lights.

import { askNote, type DiagramModel, type DiagramNodeId } from "./types"

/** What the record of one ended run says, in the terms of the diagram. */
export type TraceRun = {
  trigger:
    | "schedule"
    | "webhook"
    | "manual"
    | "retry"
    | "ticket"
    | "followup"
    | "reminder"
    | "finding"
  /** "owner/name" of the run's workspace, or null. */
  repository: string | null
  /** The tools of the run's steps, in order, with whether each one ended done. */
  tools: { name: string; done: boolean }[]
  /** True when the run had a sandbox. */
  sandbox: boolean
  network: string | null
  model: string | null
  state: "succeeded" | "failed" | "cancelled"
  label: string | null
  /** True when the run offered its handoff button. */
  handoff: boolean
}

/** A row of a box, by its index in the box. */
export type TraceRow = { node: DiagramNodeId; row: number }

export type TraceStep =
  /** The trigger box lights, with the row of the trigger when it is known. */
  | { kind: "start"; row: TraceRow | null; say: string }
  /** The dot moves along the arrow, then its end box lights. */
  | { kind: "move"; from: DiagramNodeId; to: DiagramNodeId; say?: string }
  /** A box and the arrow to it light at once, with no dot. */
  | { kind: "light"; from: DiagramNodeId; to: DiagramNodeId; say: string }
  /** The rows light one by one. */
  | { kind: "rows"; rows: TraceRow[]; say?: string }
  /** The run waits for the owner: a pause, then the answer. */
  | { kind: "approval"; say: string; answer: string | null }
  | { kind: "end"; row: TraceRow | null; say: string }

function startWords(trigger: TraceRun["trigger"], text: string | undefined) {
  switch (trigger) {
    case "retry":
      return "Started as a retry"
    case "followup":
      return "Started as a follow-up"
    default:
      return text === undefined ? "Started" : `Started by ${text}`
  }
}

const stateWord: Record<TraceRun["state"], string> = {
  succeeded: "passed",
  failed: "failed",
  cancelled: "cancelled",
}

/** The steps of the trace of `run` on the diagram of `model`. */
export function traceSteps(model: DiagramModel, run: TraceRun): TraceStep[] {
  if (model.kind === "placeholder") return []
  const { nodes } = model
  const steps: TraceStep[] = []
  const indexOf = (id: DiagramNodeId, ref: string) =>
    nodes[id]?.rows.findIndex((r) => r.ref === ref) ?? -1

  // The trigger. A ticket run takes the tickets row that names its
  // repository, else the row for every repository. A retry and a follow-up
  // keep the trigger of an earlier run, which this record does not hold.
  const inputRows = nodes.inputs.rows
  let trigger = -1
  if (run.trigger === "ticket") {
    const repo = run.repository
    trigger = inputRows.findIndex(
      (r) =>
        repo !== null &&
        r.ref?.startsWith("tickets:") === true &&
        r.ref.slice("tickets:".length).split(",").includes(repo),
    )
    if (trigger === -1) trigger = indexOf("inputs", "tickets")
  } else if (run.trigger !== "retry" && run.trigger !== "followup") {
    trigger = indexOf("inputs", run.trigger)
  }
  const triggerRow = inputRows[trigger]
  steps.push({
    kind: "start",
    row: triggerRow ? { node: "inputs", row: trigger } : null,
    say: startWords(
      run.trigger,
      triggerRow
        ? `${triggerRow.key ?? ""} ${triggerRow.text}`.trim()
        : undefined,
    ),
  })
  steps.push({ kind: "move", from: "inputs", to: "agent" })

  // The tools, each one once, in the order of its first step.
  const used = new Map<string, boolean>()
  for (const tool of run.tools) {
    used.set(tool.name, (used.get(tool.name) ?? false) || tool.done)
  }
  const readRows = [...used.keys()]
    .map((name) => indexOf("reads", name))
    .filter((i) => i !== -1)
  if (readRows.length > 0) {
    steps.push({
      kind: "light",
      from: "reads",
      to: "agent",
      say: `Reads ${readRows.length} ${readRows.length === 1 ? "tool" : "tools"}`,
    })
    steps.push({
      kind: "rows",
      rows: readRows.map((row) => ({ node: "reads", row })),
    })
  }

  if (run.sandbox && nodes.sandbox) {
    steps.push({
      kind: "move",
      from: "agent",
      to: "sandbox",
      say: "Works in the sandbox",
    })
    const refs = ["image"]
    if (run.network !== null) refs.push("network")
    if (run.model !== null) refs.push(`model:${run.model}`)
    const rows = refs
      .map((ref) => indexOf("sandbox", ref))
      .filter((i) => i !== -1)
    if (rows.length > 0) {
      steps.push({
        kind: "rows",
        rows: rows.map((row) => ({ node: "sandbox", row })),
      })
    }
  }

  const writes = [...used.entries()].flatMap(([name, done]) => {
    const row = indexOf("writes", name)
    return row === -1 ? [] : [{ name, done, row }]
  })
  if (writes.length > 0) {
    steps.push({ kind: "move", from: "agent", to: "writes" })
    for (const write of writes) {
      steps.push({ kind: "rows", rows: [{ node: "writes", row: write.row }] })
      if (nodes.writes?.rows[write.row]?.note === askNote) {
        steps.push({
          kind: "approval",
          say: `${write.name} waits for the owner`,
          answer: write.done ? "The owner approved" : null,
        })
      }
    }
  }

  const label = run.state === "succeeded" ? run.label : null
  const resultRow = label === null ? -1 : indexOf("results", label)
  const ended = `Ended: ${label ?? stateWord[run.state]}`
  if (nodes.results) {
    steps.push({ kind: "move", from: "agent", to: "results" })
  }
  steps.push({
    kind: "end",
    row: resultRow === -1 ? null : { node: "results", row: resultRow },
    say: ended,
  })
  if (run.handoff && nodes.handoff) {
    steps.push({
      kind: "move",
      from: "results",
      to: "handoff",
      say: `${ended}. Shows the ${nodes.handoff.name ?? "handoff"} button`,
    })
  }
  return steps
}
