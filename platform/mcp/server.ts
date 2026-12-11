// The MCP server of `agents mcp`: the HTTP API of the service that runs now,
// as tools for a coding session. It is a client of the service, as the
// `agents runs` commands are, so it opens no database and loads no agents
// folder. This module knows no transport: platform/cli.ts connects it to
// stdio, and a test connects it in memory.
//
// The owner gates a risky step with an answer: an approval, a budget
// override, a ticket list, a blocker card, a ticket at needs_human, the
// network level of a repository. A session that could give these answers
// to itself would remove the gate, so their tools exist only with
// `ownerControls`.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"

import { efforts } from "../define/run-model"
import {
  cutText,
  framesOf,
  readEvents,
  runHead,
  runLine,
  runPath,
  toolLabel,
  transcriptLines,
  type Frame,
  type ReadOutcome,
  type ServiceClient,
} from "../runs/service-client"

import type {
  AgentListResponse,
  AgentResponse,
  AgentSourceResponse,
  AllRunsResponse,
  AnswerApprovalResponse,
  AnswerTicketCardResponse,
  AnswerTicketListResponse,
  ApiRun,
  ApprovalChangesResponse,
  BudgetOverrideResponse,
  MachineResponse,
  ProposeTicketListResponse,
  RemoveSteerResponse,
  RepositoriesResponse,
  RepositoryWorkflowsResponse,
  RunDetailResponse,
  RunResponse,
  ScheduleControlResponse,
  ScheduleResponse,
  ScheduleRunResponse,
  SendNowResponse,
  SetRepositoryNetworkResponse,
  SkillsResponse,
  SteerRunResponse,
  StoreDeleteResponse,
  StoreResponse,
  StoreSetResponse,
  ThreadFeedResponse,
  TicketCardsResponse,
  TicketClaimResponse,
  TicketListsResponse,
  UsageResponse,
  WorkspaceToolsResponse,
} from "../http/api-types"

export type McpServerDeps = {
  client: ServiceClient
  /** Registers the tools that answer for the owner. Off by default. */
  ownerControls?: boolean
  /** The wait before a new try of a stream that broke. The default is 1 s. */
  retryMs?: number
  /** The version of the app, for the client. */
  version?: string
}

/** The longest text of one tool result. A longer one is cut, with a note. */
const maxResultChars = 30_000

/** The runs that approval_list reads at one time. */
const approvalReads = 4

/** The default and the longest wait of run_wait, in seconds. */
const waitSeconds = { default: 45, max: 300 } as const

/* ------------------------------------------------------------------
   The output
------------------------------------------------------------------ */

/** The text, cut at its end to the length of a result. */
function capped(text: string, note: string): string {
  if (text.length <= maxResultChars) return text
  const rest = text.length - maxResultChars
  return `${text.slice(0, maxResultChars)}\n... (cut: ${rest} more characters. ${note})`
}

/** Compact JSON, cut to the length of a result. */
function jsonText(value: unknown, note = "Ask for less."): string {
  return capped(JSON.stringify(value), note)
}

/** The run head with the parts that a session acts on. */
function runText(run: ApiRun): string {
  const lines = [runHead(run)]
  if (run.pullRequest !== null) {
    lines.push(`Pull request: ${run.pullRequest.url}`)
  }
  if (run.handoff !== null) {
    lines.push(
      `Handoff: "${run.handoff.label}" to the agent ${run.handoff.agentId}. The owner starts it from the console.`,
    )
  }
  if (run.state === "waiting") {
    lines.push(
      "The run is in the waiting state: it waits for the owner, or for its resume after an answer. approval_list shows an approval with no answer.",
    )
  }
  return lines.join("\n")
}

/** The transcript of the events. A long one keeps its end, with a note. */
function transcriptText(events: readonly Frame[]): string {
  const text = events
    .flatMap(
      (event) =>
        transcriptLines(
          event,
          typeof event.step === "number"
            ? `run_show with step ${event.step} has it all`
            : "run_show with a step has it all",
        ) ?? [],
    )
    .join("\n")
    .trimEnd()
  if (text.length <= maxResultChars) return text
  const cut = text.length - maxResultChars
  return `... (cut: the first ${cut} characters of the transcript. run_show with a step gives one step in full)\n${text.slice(cut)}`
}

/**
 * Compact JSON of a list that takes no filter, from the character `offset`.
 * A part that is cut names the offset of the next part, so a session can
 * read all of a long list.
 */
function pagedJson(value: unknown, offset = 0): string {
  const text = JSON.stringify(value)
  if (offset === 0 && text.length <= maxResultChars) return text
  if (offset >= text.length) {
    return `The result has ${text.length} characters, so no part starts at ${offset}.`
  }
  const end = Math.min(text.length, offset + maxResultChars)
  const next =
    end < text.length
      ? `Call again with offset ${end} for the next part.`
      : "This is the last part."
  return `${text.slice(offset, end)}\n... (characters ${offset} to ${end} of ${text.length}. ${next})`
}

/** What a wait returns, for each outcome. */
function outcomeText(outcome: ReadOutcome, seconds: number): string {
  switch (outcome) {
    case "waiting":
      return "Outcome: waiting. The run waits for the owner to answer an approval. approval_list shows it. Call run_wait again after the answer."
    case "timeout":
      return `Outcome: timeout. The run did not end in ${seconds}s, and it goes on. Call run_wait again.`
    case null:
      return "Outcome: none. The run goes on."
    default:
      return `Outcome: ${outcome}.`
  }
}

/* ------------------------------------------------------------------
   The tools
------------------------------------------------------------------ */

/** What a tool does to the service, for its annotations. */
type Effect = "read" | "write" | "destructive"

type Tool = {
  name: string
  description: string
  input: z.ZodRawShape
  effect: Effect
  /** True for a tool that answers for the owner (see the top of the file). */
  owner: boolean
  /** `signal` aborts when the client cancels the call. */
  run: (args: Record<string, unknown>, signal?: AbortSignal) => Promise<string>
}

function tool<Shape extends z.ZodRawShape>(spec: {
  name: string
  description: string
  input: Shape
  effect: Effect
  owner?: boolean
  run: (
    args: z.output<z.ZodObject<Shape>>,
    signal?: AbortSignal,
  ) => Promise<string>
}): Tool {
  return {
    ...spec,
    owner: spec.owner ?? false,
    // The server checks the arguments against `input` before the call.
    run: spec.run as Tool["run"],
  }
}

const runStates = [
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
] as const

const runId = z.string().describe("The id of the run (a UUID).")
const agentId = z
  .string()
  .describe("The id of the agent, as agent_list gives it.")
const scheduleId = z
  .string()
  .describe(
    'The id of the schedule, as schedule_list gives it, such as "digest-s0".',
  )
const model = z
  .string()
  .optional()
  .describe(
    "A model that the agent allows (agent_show lists them). The default is the one of the agent or the earlier run.",
  )
const effort = z
  .enum(efforts)
  .optional()
  .describe(
    "The effort of the model. The default is the one of the agent or the earlier run.",
  )
const wait = z
  .boolean()
  .optional()
  .describe(
    "True to wait for the new run as run_wait does, and return its answer.",
  )
const timeoutSeconds = z
  .number()
  .int()
  .min(1)
  .max(waitSeconds.max)
  .optional()
  .describe(
    `The longest wait in seconds, ${waitSeconds.default} by default, at most ${waitSeconds.max}. A client may cut a call that takes longer than its own timeout.`,
  )
const repositoryName = z
  .string()
  // No "." or ".." part: a fetch would resolve it to another path.
  .regex(/^(?!\.{1,2}\/)[\w.-]+\/(?!\.{1,2}$)[\w.-]+$/)
  .describe('The repository, as "owner/name".')
const offset = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe(
    "The character at which the result starts, for the next part of a long result. A result that is cut names it.",
  )
const ticketKey = {
  repository: repositoryName,
  issue: z.number().int().min(1).describe("The number of the ticket issue."),
  attempt: z
    .number()
    .int()
    .min(1)
    .describe(
      "The attempt of the claim, as ticket_lists_show gives it. A stale one is refused.",
    ),
}

function encode(id: string): string {
  return encodeURIComponent(id)
}

/** The approvals of one run, from its events, in order. */
async function approvalsOf(
  client: ServiceClient,
  id: string,
  retryMs: number,
): Promise<Record<string, unknown>[]> {
  const found = new Map<string, Record<string, unknown>>()
  await readEvents(client, id, { follow: false, retryMs }, (event) => {
    const approvalId = typeof event.id === "string" ? event.id : undefined
    if (approvalId === undefined) return
    if (event.type === "approval") {
      const { type: _type, seq: _seq, loggedAt: _loggedAt, ...rest } = event
      found.set(approvalId, { ...rest, runId: id })
    }
    const known = found.get(approvalId)
    if (event.type === "approval.update" && known !== undefined) {
      found.set(approvalId, { ...known, state: event.state, note: event.note })
    }
  })
  return [...found.values()]
}

/** The ids of the runs that wait for the owner now. */
async function waitingRuns(client: ServiceClient): Promise<string[]> {
  // The first frame of the live stream lists every run that has not ended.
  const abort = new AbortController()
  try {
    const response = await client.stream("/api/events", 0, abort.signal)
    for await (const frame of framesOf(response)) {
      if (frame.type !== "snapshot" || !Array.isArray(frame.runs)) continue
      return (frame.runs as { id: string; state: string }[])
        .filter((run) => run.state === "waiting")
        .map((run) => run.id)
    }
    return []
  } finally {
    abort.abort()
  }
}

function modelFields(args: { model?: string; effort?: string }) {
  return {
    ...(args.model === undefined ? {} : { model: args.model }),
    ...(args.effort === undefined ? {} : { effort: args.effort }),
  }
}

function tools(deps: McpServerDeps): Tool[] {
  const { client } = deps
  const retryMs = deps.retryMs ?? 1000

  /** Follows a run to its end, to a wait for the owner, or to the timeout. */
  async function waitFor(
    id: string,
    seconds: number,
    cancelled?: AbortSignal,
  ): Promise<string> {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), seconds * 1000)
    // A call that the client cancelled must not keep the stream open.
    const stop = () => abort.abort()
    if (cancelled?.aborted === true) stop()
    cancelled?.addEventListener("abort", stop, { once: true })
    const events: Frame[] = []
    let outcome: ReadOutcome
    try {
      outcome = await readEvents(
        client,
        id,
        { follow: true, retryMs, signal: abort.signal },
        (event) => {
          events.push(event)
        },
      )
    } finally {
      clearTimeout(timer)
      cancelled?.removeEventListener("abort", stop)
    }
    const detail = await client.get<RunDetailResponse>(runPath(id))
    return [
      outcomeText(outcome, seconds),
      "",
      runText(detail.run),
      "",
      transcriptText(events),
    ]
      .join("\n")
      .trimEnd()
  }

  /** The text of a new run, or its answer when the call asked to wait. */
  async function started(
    { run }: RunResponse,
    args: { wait?: boolean; timeoutSeconds?: number },
    cancelled?: AbortSignal,
  ): Promise<string> {
    if (args.wait !== true) {
      return `Started: ${runLine(run)}\nrun_wait follows it to its answer.`
    }
    return waitFor(
      run.id,
      args.timeoutSeconds ?? waitSeconds.default,
      cancelled,
    )
  }

  return [
    /* ---------------- Agents ---------------- */
    tool({
      name: "agent_list",
      description:
        "List the agents of the service: id, description, triggers, models and tools.",
      input: { offset },
      effect: "read",
      run: async (args) =>
        pagedJson(
          await client.get<AgentListResponse>("/api/agents"),
          args.offset,
        ),
    }),
    tool({
      name: "agent_show",
      description:
        "Show one agent: its tools and their rules (auto or ask), models, efforts, limits, budget and workspace.",
      input: { agentId },
      effect: "read",
      run: async (args) => {
        const agent = await client.get<AgentResponse>(
          `/api/agents/${encode(args.agentId)}`,
        )
        if (agent.kind !== "agent" || agent.workspace === null) {
          return jsonText(agent)
        }
        const { tools: imageTools } = await client.get<WorkspaceToolsResponse>(
          `/api/agents/${encode(args.agentId)}/workspace-tools`,
        )
        return jsonText({ ...agent, workspaceImageTools: imageTools })
      },
    }),
    tool({
      name: "agent_source",
      description: "Read the TypeScript definition file of an agent.",
      input: { agentId },
      effect: "read",
      run: async (args) => {
        const source = await client.get<AgentSourceResponse>(
          `/api/agents/${encode(args.agentId)}/source`,
        )
        return capped(`${source.path}\n\n${source.text}`, "The file is longer.")
      },
    }),
    tool({
      name: "skill_list",
      description:
        "List the skills that a message can call with a slash: of an agent (at the head of its repository), or of a run (at the base commit of its chat). Give agentId or runId.",
      input: {
        agentId: agentId.optional(),
        runId: runId.optional(),
      },
      effect: "read",
      run: async (args) => {
        if ((args.agentId === undefined) === (args.runId === undefined)) {
          throw new Error("Give agentId or runId, not both.")
        }
        const path =
          args.runId === undefined
            ? `/api/agents/${encode(args.agentId ?? "")}/skills`
            : `${runPath(args.runId)}/skills`
        return jsonText(await client.get<SkillsResponse>(path))
      },
    }),

    /* ---------------- Runs ---------------- */
    tool({
      name: "run_start",
      description:
        "Start a run of an agent with a task. With wait, it returns the answer of the agent, a wait for the owner, or a timeout.",
      input: {
        agentId,
        input: z
          .string()
          .optional()
          .describe("The task: the text of the manual input of the agent."),
        repository: repositoryName
          .optional()
          .describe(
            'The repository, as "owner/name", for an agent with no fixed one.',
          ),
        model,
        effort,
        wait,
        timeoutSeconds,
      },
      effect: "write",
      run: async (args, signal) =>
        started(
          await client.send<RunResponse>("POST", "/api/runs", {
            agentId: args.agentId,
            ...(args.input === undefined ? {} : { input: args.input }),
            ...(args.repository === undefined
              ? {}
              : { repository: args.repository }),
            ...modelFields(args),
          }),
          args,
          signal,
        ),
    }),
    tool({
      name: "run_list",
      description:
        "List runs, newest first: id, agent, number, state, time and title.",
      input: {
        agentId: agentId.optional().describe("Only the runs of this agent."),
        state: z
          .enum(runStates)
          .optional()
          .describe("Only the runs in this state."),
        trigger: z
          .enum(["schedule", "webhook", "manual", "retry", "ticket"])
          .optional()
          .describe("Only the runs of this trigger."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "The number of runs to read, 20 by default. A state filter applies to these runs.",
          ),
        before: z
          .string()
          .optional()
          .describe("The cursor of the next page, from an earlier run_list."),
      },
      effect: "read",
      run: async (args) => {
        const query = new URLSearchParams()
        if (args.agentId !== undefined) query.set("agent", args.agentId)
        if (args.state !== undefined) query.set("filter", args.state)
        if (args.trigger !== undefined) query.set("trigger", args.trigger)
        if (args.before !== undefined) query.set("before", args.before)
        query.set("limit", String(args.limit ?? 20))
        const page = await client.get<AllRunsResponse>(`/api/runs?${query}`)
        const lines = page.feed.flatMap((entry) =>
          entry.kind === "missed"
            ? []
            : [
                entry.kind === "queued"
                  ? `${runLine(entry.run)}  (queued: ${entry.reason})`
                  : runLine(entry.run),
              ],
        )
        if (page.nextCursor !== null) {
          lines.push(`Next page: before=${page.nextCursor}`)
        }
        return lines.length === 0
          ? "No runs."
          : capped(lines.join("\n"), "Ask for a lower limit.")
      },
    }),
    tool({
      name: "run_show",
      description:
        "Show a run and its transcript so far. A long tool input or output is cut: give a step to read that step in full.",
      input: {
        runId,
        step: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("One step to show in full, in place of the transcript."),
      },
      effect: "read",
      run: async (args) => {
        const detail = await client.get<RunDetailResponse>(runPath(args.runId))
        const events: Frame[] = []
        await readEvents(
          client,
          args.runId,
          { follow: false, retryMs },
          (event) => {
            if (args.step === undefined || event.step === args.step) {
              events.push(event)
            }
          },
        )
        if (args.step === undefined) {
          const chain =
            detail.chain.length > 1
              ? `Chat: ${detail.chain.map((run) => `#${run.number} ${run.state}`).join(", ")}. The tip takes a follow-up: ${detail.tip ?? "none"}`
              : null
          return [
            runText(detail.run),
            ...(chain === null ? [] : [chain]),
            "",
            transcriptText(events),
          ]
            .join("\n")
            .trimEnd()
        }
        const step = detail.steps.find((item) => item.step === args.step)
        if (step === undefined) {
          throw new Error(`The run has no step ${args.step}.`)
        }
        const parts = events.flatMap((event) => {
          switch (event.type) {
            case "tool.input":
              return [
                `Input of ${toolLabel(String(event.toolName))}:\n${JSON.stringify(event.input, null, 2)}`,
              ]
            case "tool.result":
              return [
                `${event.isError === true ? "Error" : "Output"}:\n${String(event.output)}`,
              ]
            case "step.end":
              return typeof event.text === "string" ? [String(event.text)] : []
            default:
              return []
          }
        })
        return capped(
          [
            `Step ${step.step}: ${step.kind}${step.toolName === null ? "" : ` ${step.toolName}`}, ${step.status}`,
            ...parts,
          ].join("\n\n"),
          "The step is longer.",
        )
      },
    }),
    tool({
      name: "run_wait",
      description: `Wait for a run to end, and return its answer. It always returns: when the run waits for the owner (outcome "waiting"), or after the timeout (outcome "timeout"), with the run going on.`,
      input: { runId, timeoutSeconds },
      effect: "read",
      run: async (args, signal) =>
        waitFor(args.runId, args.timeoutSeconds ?? waitSeconds.default, signal),
    }),
    tool({
      name: "run_cancel",
      description: "Cancel a run that has not ended.",
      input: { runId },
      effect: "destructive",
      run: async (args) => {
        const { run } = await client.send<RunResponse>(
          "POST",
          `${runPath(args.runId)}/cancel`,
        )
        return `Cancelled: ${runLine(run)}`
      },
    }),
    tool({
      name: "run_steer",
      description:
        "Send a message to a live run. A running run reads it at its next model call. A run that waits for the owner keeps it as a note for the coming answer.",
      input: {
        runId,
        text: z.string().min(1).max(10_000).describe("The message."),
      },
      effect: "write",
      run: async (args) => {
        const body = await client.send<SteerRunResponse>(
          "POST",
          `${runPath(args.runId)}/steer`,
          { text: args.text },
        )
        return body.kind === "steer"
          ? `Sent as steer ${body.id}. The agent reads it at its next model call. run_steer_remove takes it back before that.`
          : `Kept as note ${body.id} for the coming answer of the owner.`
      },
    }),
    tool({
      name: "run_steer_remove",
      description: "Take back a steer before the model reads it.",
      input: {
        runId,
        steerId: z
          .string()
          .describe("The id of the steer, as run_steer gives it."),
      },
      effect: "destructive",
      run: async (args) => {
        const body = await client.send<RemoveSteerResponse>(
          "DELETE",
          `${runPath(args.runId)}/steer/${encode(args.steerId)}`,
        )
        return `Removed steer ${body.id}.`
      },
    }),
    tool({
      name: "run_steer_send_now",
      description:
        "Send a queued steer now: the run stops its current model call and reads the steer.",
      input: {
        runId,
        steerId: z
          .string()
          .describe("The id of the steer, as run_steer gives it."),
      },
      effect: "write",
      run: async (args) => {
        const body = await client.send<SendNowResponse>(
          "POST",
          `${runPath(args.runId)}/steer/${encode(args.steerId)}/now`,
        )
        return `Sending steer ${body.id} now.`
      },
    }),
    tool({
      name: "run_retry",
      description:
        "Retry a failed run as a new run. From the failed step by default, or from the start.",
      input: {
        runId,
        from: z
          .enum(["step", "start"])
          .optional()
          .describe(
            '"step" (the default) reuses the steps before the failed step. "start" starts again with the same input.',
          ),
        model,
        effort,
        wait,
        timeoutSeconds,
      },
      effect: "write",
      run: async (args, signal) =>
        started(
          await client.send<RunResponse>(
            "POST",
            `${runPath(args.runId)}/retry`,
            {
              from: args.from ?? "step",
              ...modelFields(args),
            },
          ),
          args,
          signal,
        ),
    }),
    tool({
      name: "run_follow_up",
      description:
        "Send a follow-up message to a run that ended. A new run goes on with its session and a copy of its workspace.",
      input: {
        runId: runId.describe(
          "The id of the run that ended. run_show names the run of the chat that takes a follow-up.",
        ),
        text: z.string().min(1).max(10_000).describe("The message."),
        model,
        effort,
        wait,
        timeoutSeconds,
      },
      effect: "write",
      run: async (args, signal) =>
        started(
          await client.send<RunResponse>(
            "POST",
            `${runPath(args.runId)}/follow-up`,
            {
              text: args.text,
              ...modelFields(args),
            },
          ),
          args,
          signal,
        ),
    }),
    tool({
      name: "run_budget_override",
      description:
        "Start a queued run that a budget limit holds, past the limit. An owner control.",
      input: { runId },
      effect: "write",
      owner: true,
      run: async (args) => {
        const { run } = await client.send<BudgetOverrideResponse>(
          "POST",
          `${runPath(args.runId)}/budget-override`,
        )
        return `Released past the budget: ${runLine(run)}`
      },
    }),

    /* ---------------- Approvals ---------------- */
    tool({
      name: "approval_list",
      description:
        "List the approvals that wait for the owner, of all runs. With runId: every approval of that run, answered or not.",
      input: {
        runId: runId.optional().describe("One run, for all of its approvals."),
        offset,
      },
      effect: "read",
      run: async (args) => {
        if (args.runId !== undefined) {
          const approvals = await approvalsOf(client, args.runId, retryMs)
          return approvals.length === 0
            ? "The run has no approvals."
            : pagedJson(approvals, args.offset)
        }
        // Each run is one replay of its events, so a few run at a time.
        const ids = await waitingRuns(client)
        const pending: Record<string, unknown>[] = []
        for (let at = 0; at < ids.length; at += approvalReads) {
          const group = await Promise.all(
            ids
              .slice(at, at + approvalReads)
              .map((id) => approvalsOf(client, id, retryMs)),
          )
          pending.push(
            ...group.flat().filter((item) => item.state === "pending"),
          )
        }
        return pending.length === 0
          ? "No approval waits for the owner."
          : pagedJson(pending, args.offset)
      },
    }),
    tool({
      name: "approval_changes",
      description:
        "Read the changed files of an approval card, such as the diff of a pull request that a run asks to open.",
      input: {
        approvalId: z
          .string()
          .describe("The id of the approval, as approval_list gives it."),
      },
      effect: "read",
      run: async (args) => {
        const { files } = await client.get<ApprovalChangesResponse>(
          `/api/approvals/${encode(args.approvalId)}/changes`,
        )
        if (files.length === 0) return "The approval changes no file."
        return capped(
          files
            .map((file) => {
              const head = `${file.path} (+${file.added ?? 0} -${file.removed ?? 0})`
              if (file.patch === null)
                return `${head}: no patch (${file.omitted ?? "omitted"})`
              return `${head}\n${cutText(file.patch, 400, 20_000, "the console has the whole file")}`
            })
            .join("\n\n"),
          "The console has every file.",
        )
      },
    }),
    tool({
      name: "approval_answer",
      description:
        "Approve or deny an approval that waits. The run goes on with the answer. An owner control.",
      input: {
        approvalId: z
          .string()
          .describe("The id of the approval, as approval_list gives it."),
        decision: z.enum(["approve", "deny"]).describe("The answer."),
        note: z
          .string()
          .optional()
          .describe("A note for the agent with the answer."),
      },
      effect: "write",
      owner: true,
      run: async (args) => {
        const body = await client.send<AnswerApprovalResponse>(
          "POST",
          `/api/approvals/${encode(args.approvalId)}`,
          {
            decision: args.decision,
            ...(args.note === undefined ? {} : { note: args.note }),
          },
        )
        return `Approval ${body.approval.id}: ${body.approval.state}.\n${runLine(body.run)}`
      },
    }),

    /* ---------------- Threads ---------------- */
    tool({
      name: "thread_list",
      description:
        "List the threads (a first run and its follow-ups), as the Runs screen shows them. Each one has its newest run.",
      input: {
        view: z
          .enum(["all", "needs-you", "failed", "pull-request"])
          .optional()
          .describe(
            '"needs-you": the newest run waits for the owner, or failed since the owner last opened the thread. The default is "all".',
          ),
        status: z
          .enum([
            "needs-you",
            "running",
            "queued",
            "failed",
            "succeeded",
            "cancelled",
          ])
          .optional()
          .describe("Only the threads in this status."),
        agentId: agentId.optional().describe("Only the threads of this agent."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe("The number of threads, 20 by default."),
        before: z
          .string()
          .optional()
          .describe(
            "The cursor of the next page, from an earlier thread_list.",
          ),
      },
      effect: "read",
      run: async (args) => {
        const query = new URLSearchParams({ group: "none" })
        if (args.view !== undefined) query.set("view", args.view)
        if (args.status !== undefined) query.set("status", args.status)
        if (args.agentId !== undefined) query.set("agent", args.agentId)
        if (args.before !== undefined) query.set("before", args.before)
        query.set("limit", String(args.limit ?? 20))
        const page = await client.get<ThreadFeedResponse>(
          `/api/threads?${query}`,
        )
        const lines = page.feed.flatMap((entry) => {
          if (entry.kind !== "thread") return []
          const { thread } = entry
          const flags = [
            thread.needsYou ? "needs you" : null,
            thread.pullRequest === null ? null : `PR ${thread.pullRequest.url}`,
          ].filter((flag) => flag !== null)
          return [
            `${thread.chain}  ${thread.runs} run(s)  $${thread.costUsd.toFixed(4)}  ${thread.title}${flags.length > 0 ? `  (${flags.join(", ")})` : ""}\n  newest: ${runLine(thread.run)}`,
          ]
        })
        if (page.nextCursor !== null)
          lines.push(`Next page: before=${page.nextCursor}`)
        return lines.length === 0
          ? "No threads."
          : capped(lines.join("\n"), "Ask for a lower limit.")
      },
    }),

    /* ---------------- Tickets ---------------- */
    tool({
      name: "ticket_lists_show",
      description:
        "List the ticket lists of the ticket loop, newest first, with each ticket, its claim and its attempts.",
      input: {
        state: z
          .enum(["pending", "approved", "denied", "closed"])
          .optional()
          .describe("Only the lists in this state."),
      },
      effect: "read",
      run: async (args) => {
        const query = args.state === undefined ? "" : `?state=${args.state}`
        const { lists } = await client.get<TicketListsResponse>(
          `/api/ticket-lists${query}`,
        )
        return lists.length === 0
          ? "No ticket lists."
          : jsonText(lists, "Give a state.")
      },
    }),
    tool({
      name: "ticket_list_propose",
      description:
        "Propose a ticket list: the sub-issues of a spec issue for the ticket loop to run. The owner approves it in the console.",
      input: {
        repository: repositoryName,
        specIssue: z
          .number()
          .int()
          .min(1)
          .describe("The number of the spec issue."),
        issues: z
          .array(z.number().int().min(1))
          .min(1)
          .describe("The ticket issues, in order."),
      },
      effect: "write",
      run: async (args) => {
        const { list } = await client.send<ProposeTicketListResponse>(
          "POST",
          "/api/ticket-lists",
          args,
        )
        return jsonText(list)
      },
    }),
    tool({
      name: "ticket_list_answer",
      description: "Approve or deny a pending ticket list. An owner control.",
      input: {
        listId: z.string().describe("The id of the list."),
        answer: z.enum(["approve", "deny"]).describe("The answer."),
        version: z
          .number()
          .int()
          .min(1)
          .describe(
            "The version of the list that you read. A stale one is refused.",
          ),
        note: z
          .string()
          .max(2000)
          .optional()
          .describe("A note with the answer."),
        issues: z
          .array(z.number().int().min(1))
          .optional()
          .describe(
            "Approve only: the tickets to keep. The default is every ticket.",
          ),
      },
      effect: "write",
      owner: true,
      run: async ({ listId, ...answer }) => {
        const { list } = await client.send<AnswerTicketListResponse>(
          "POST",
          `/api/ticket-lists/${encode(listId)}/answer`,
          answer,
        )
        return jsonText(list)
      },
    }),
    tool({
      name: "ticket_card_list",
      description:
        "List the blocker cards: a blocker of a ticket closed with no merged pull request, and the owner decides. Oldest first.",
      input: {
        state: z
          .enum(["pending", "answered", "closed"])
          .optional()
          .describe("Only the cards in this state."),
      },
      effect: "read",
      run: async (args) => {
        const query = args.state === undefined ? "" : `?state=${args.state}`
        const { cards } = await client.get<TicketCardsResponse>(
          `/api/ticket-cards${query}`,
        )
        return cards.length === 0
          ? "No blocker cards."
          : jsonText(cards, "Give a state.")
      },
    }),
    tool({
      name: "ticket_card_answer",
      description:
        "Answer a blocker card. Release marks the blocker done. Cancel drops the tickets that wait on it. An owner control.",
      input: {
        cardId: z.string().describe("The id of the card."),
        answer: z.enum(["release", "cancel"]).describe("The answer."),
        version: z
          .number()
          .int()
          .min(1)
          .describe(
            "The version of the card that you read. A stale one is refused.",
          ),
        note: z
          .string()
          .max(2000)
          .optional()
          .describe("A note with the answer."),
      },
      effect: "write",
      owner: true,
      run: async ({ cardId, ...answer }) => {
        const { card } = await client.send<AnswerTicketCardResponse>(
          "POST",
          `/api/ticket-cards/${encode(cardId)}/answer`,
          answer,
        )
        return jsonText(card)
      },
    }),
    tool({
      name: "ticket_claim_retry",
      description:
        "Retry a ticket that needs the owner, as a new attempt. An owner control.",
      input: { ...ticketKey, model, effort },
      effect: "write",
      owner: true,
      run: async (args) => {
        const { claim } = await client.send<TicketClaimResponse>(
          "POST",
          "/api/ticket-claims/retry",
          args,
        )
        return jsonText(claim)
      },
    }),
    tool({
      name: "ticket_claim_release",
      description:
        "Let go of a ticket that needs the owner. The loop never runs it again. An owner control.",
      input: ticketKey,
      effect: "destructive",
      owner: true,
      run: async (args) => {
        const { claim } = await client.send<TicketClaimResponse>(
          "POST",
          "/api/ticket-claims/release",
          args,
        )
        return jsonText(claim)
      },
    }),

    /* ---------------- Schedule ---------------- */
    tool({
      name: "schedule_list",
      description:
        "List the schedules with their next slots, the agents with no schedule, and the slots missed in the last 7 days.",
      input: { offset },
      effect: "read",
      run: async (args) =>
        pagedJson(
          await client.get<ScheduleResponse>("/api/schedule"),
          args.offset,
        ),
    }),
    ...(
      [
        [
          "schedule_pause",
          "pause",
          "Pause a schedule. No slot makes a run until a resume.",
        ],
        ["schedule_resume", "resume", "Resume a paused schedule."],
        ["schedule_skip", "skip", "Skip the next slot of a schedule."],
      ] as const
    ).map(([name, action, description]) =>
      tool({
        name,
        description,
        input: { scheduleId },
        effect: "write",
        run: async (args) => {
          const { schedule } = await client.send<ScheduleControlResponse>(
            "POST",
            `/api/schedule/${encode(args.scheduleId)}/${action}`,
          )
          return jsonText(schedule)
        },
      }),
    ),
    tool({
      name: "schedule_unskip",
      description: "Take back the skip of one slot of a schedule.",
      input: {
        scheduleId,
        slot: z
          .string()
          .describe(
            'The local slot key, as schedule_list gives it, such as "2026-12-01T07:00[Etc/UTC]".',
          ),
      },
      effect: "write",
      run: async (args) => {
        const { schedule } = await client.send<ScheduleControlResponse>(
          "DELETE",
          `/api/schedule/${encode(args.scheduleId)}/skip`,
          { slot: args.slot },
        )
        return jsonText(schedule)
      },
    }),
    tool({
      name: "schedule_run_now",
      description: "Start a run of a schedule now, out of its slots.",
      input: { scheduleId },
      effect: "write",
      run: async (args) => {
        const { run } = await client.send<ScheduleRunResponse>(
          "POST",
          `/api/schedule/${encode(args.scheduleId)}/run`,
        )
        return `Started: ${runLine(run)}\nrun_wait follows it to its answer.`
      },
    }),

    /* ---------------- The store of an agent ---------------- */
    tool({
      name: "store_get",
      description:
        "Read the store of an agent: every key, or one. Each entry has its updatedAt, which a write names.",
      input: {
        agentId,
        key: z
          .string()
          .optional()
          .describe("One key. The default is every key."),
      },
      effect: "read",
      run: async (args) => {
        const { entries } = await client.get<StoreResponse>(
          `/api/agents/${encode(args.agentId)}/store`,
        )
        if (args.key === undefined) {
          return entries.length === 0
            ? "The store is empty."
            : jsonText(entries, "Give a key.")
        }
        const entry = entries.find((item) => item.key === args.key)
        if (entry === undefined)
          throw new Error(`The store has no key "${args.key}".`)
        return jsonText(entry, "The value is longer.")
      },
    }),
    tool({
      name: "store_set",
      description:
        "Write one key of the store of an agent. A value that changed since you read it is refused.",
      input: {
        agentId,
        key: z.string().min(1).describe("The key."),
        value: z.json().describe("The value, as JSON."),
        expectedUpdatedAt: z
          .string()
          .nullable()
          .describe(
            "The updatedAt of the value that store_get gave, or null for a new key.",
          ),
      },
      effect: "write",
      run: async ({ agentId: id, ...write }) => {
        const { entry } = await client.send<StoreSetResponse>(
          "POST",
          `/api/agents/${encode(id)}/store`,
          write,
        )
        return jsonText(entry)
      },
    }),
    tool({
      name: "store_delete",
      description:
        "Delete one key of the store of an agent. A value that changed since you read it is refused.",
      input: {
        agentId,
        key: z.string().min(1).describe("The key."),
        expectedUpdatedAt: z
          .string()
          .describe("The updatedAt of the value that store_get gave."),
      },
      effect: "destructive",
      run: async ({ agentId: id, ...target }) => {
        const body = await client.send<StoreDeleteResponse>(
          "DELETE",
          `/api/agents/${encode(id)}/store`,
          target,
        )
        return `Deleted the key "${body.key}".`
      },
    }),

    /* ---------------- The service ---------------- */
    tool({
      name: "usage_show",
      description:
        "Show the spend: the plan windows, the share of the agents, and the budget of each agent.",
      input: { offset },
      effect: "read",
      run: async (args) =>
        pagedJson(await client.get<UsageResponse>("/api/usage"), args.offset),
    }),
    tool({
      name: "machine_show",
      description:
        "Show the machine of the service: CPU, memory, disk, Postgres, live and queued runs, sandboxes, version and relay.",
      input: {},
      effect: "read",
      run: async () => {
        // The 24 hours of samples are for the chart of the console.
        const { samples: _samples, ...machine } =
          await client.get<MachineResponse>("/api/machine")
        return jsonText(machine)
      },
    }),
    tool({
      name: "repository_list",
      description:
        "List the repositories that the GitHub App reaches, with the network level of each.",
      input: { offset },
      effect: "read",
      run: async (args) => {
        const { repositories } =
          await client.get<RepositoriesResponse>("/api/repositories")
        return pagedJson(repositories, args.offset)
      },
    }),
    tool({
      name: "repository_workflows",
      description:
        "List the workflows of a repository that a run's branch can trigger and that may read a secret.",
      input: { repository: repositoryName },
      effect: "read",
      run: async (args) =>
        jsonText(
          await client.get<RepositoryWorkflowsResponse>(
            `/api/repositories/${args.repository}/workflows`,
          ),
        ),
    }),
    tool({
      name: "repository_network_set",
      description:
        "Set the network level that the sandbox of a run of a repository gets. An owner control.",
      input: {
        repository: repositoryName,
        level: z
          .enum(["none", "limited", "full"])
          .describe(
            '"none": nothing. "limited": the package registries and GitHub downloads. "full": any public host.',
          ),
      },
      effect: "write",
      owner: true,
      run: async (args) => {
        const body = await client.send<SetRepositoryNetworkResponse>(
          "PUT",
          `/api/repositories/${args.repository}/network`,
          { level: args.level },
        )
        return `${body.repository}: ${body.network}`
      },
    }),
  ]
}

/** The MCP server, with no transport. The caller connects one. */
export function createMcpServer(deps: McpServerDeps): McpServer {
  const server = new McpServer({
    name: "agents",
    version: deps.version ?? "0.0.0",
  })
  for (const item of tools(deps)) {
    if (item.owner && deps.ownerControls !== true) continue
    server.registerTool(
      item.name,
      {
        description: item.description,
        inputSchema: item.input,
        annotations: {
          readOnlyHint: item.effect === "read",
          destructiveHint: item.effect === "destructive",
          openWorldHint: false,
        },
      },
      async (args: Record<string, unknown>, extra) => ({
        content: [{ type: "text", text: await item.run(args, extra.signal) }],
      }),
    )
  }
  return server
}
