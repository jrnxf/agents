// Plain types only. The web app imports this file with `import type`, so
// nothing here may pull in server code.

import type {
  ApprovalState,
  StepStartEvent,
  ToolInputEvent,
} from "../runtime/events"

// The one shape of every error body (spec 5.14).
export type ApiErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "method_not_allowed"
  | "payload_too_large"
  | "unsupported_media_type"
  | "unavailable"
  | "internal"

export type ApiError = { error: { code: ApiErrorCode; message: string } }

export type ApiTrigger =
  | {
      kind: "schedule"
      cron: string
      timeZone: string
      catchUp: string
      catchUpMs: number
    }
  | {
      kind: "webhook"
      signatureHeader: string
      deliveryIdHeader: string
      // The body schema stays on the server. The UI only needs to know that
      // the webhook checks one.
      checksInput: boolean
    }
  | {
      kind: "manual"
      input: { label: string; required: boolean } | null
    }

// How the UI shows the result and the live output of a tool (M4 8, D18).
// The UI picks the block from this field, never from the name of the tool.
export type ApiOutputFormat = "text" | "terminal" | "diff"

export type ApiTool = {
  // The `server.tool` form, never the SDK form.
  name: string
  description: string
  effect: "read" | "write"
  output: ApiOutputFormat
}

export type ApiAtBudget = "ask" | "queue"

type ApiAgentBase = {
  kind: "agent"
  id: string
  description: string
  // The definition file, from the working folder of the service.
  file: string
  model: string
  triggers: ApiTrigger[]
  tools: ApiTool[]
  // The rule of each tool by name, after the defaults of spec 5.7.
  policy: Record<string, "auto" | "ask">
  // `maxMinutes` is the time in the state `running` (M4 6.9).
  limits: { maxTurns: number; maxMinutes: number }
  // The sandbox of each run (M4 7, 8 E3). Null for an agent with none.
  workspace: ApiWorkspace | null
}

export type ApiWorkspace = {
  // "owner/name".
  repository: string
  // The branch of a run, with `<run>` in place of the run number.
  branch: string
  // The rule of the call that opens the pull request of a run. Null for an
  // agent that opens none.
  pullRequest: "auto" | "ask" | null
  // The hosts that the sandbox can reach. Empty: no outbound connection.
  egress: string[]
  // The tools in the image, from the label that the image build writes.
  // Null when the image is not on the machine or has no label.
  tools: string[] | null
  limits: {
    memoryMb: number
    cpus: number
    diskGb: number
    // The longest time of one command.
    commandSec: number
  }
  // The days that a failed or cancelled run keeps its workspace.
  keepDays: number
}

export type ApiAgent = ApiAgentBase &
  (
    | { pool: "plan"; budget: { usdPerWeek: number; atBudget: ApiAtBudget } }
    | { pool: "api"; budget: { usdPerMonth: number; atBudget: ApiAtBudget } }
  )

export type ApiPlaceholder = {
  kind: "placeholder"
  id: string
  description: string
  file: string
  // Place in the build order, starting at 1.
  order: number
}

export type ApiAgentEntry = ApiAgent | ApiPlaceholder

export type AgentListResponse = { agents: ApiAgentEntry[] }
export type AgentResponse = ApiAgentEntry
export type AgentSourceResponse = {
  path: string
  language: "typescript"
  text: string
}

export type ApiJson =
  null | boolean | number | string | ApiJson[] | { [key: string]: ApiJson }

export type ApiRunState =
  "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled"

export type ApiTokens = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  thinkingTokens: number
}

export type ApiRun = {
  id: string
  agentId: string
  // Counts up for each agent.
  number: number
  state: ApiRunState
  trigger: {
    kind: "schedule" | "webhook" | "manual" | "retry"
    detail: ApiJson | null
  }
  retryOf: string | null
  input: ApiJson | null
  title: string
  pool: "plan" | "api"
  resultSentence: string | null
  foldLabel: string | null
  // The link of the result, such as a pull request (M4 8, E4). An https URL,
  // or null. A list and a detail of runs give it. The answer of a control
  // has null.
  resultUrl: string | null
  // What is left of the workspace of the run. Null for a run with none, and
  // in the answer of a control.
  workspace: ApiRunWorkspace | null
  // The failed step of a failed run, or null when it failed before step 1.
  failedStep: number | null
  failureMessage: string | null
  // Where the failure came from. Null for a run that is not failed, or that
  // failed before the kind was kept. "result" means no valid result: then the
  // message is the last text of the model and the detail is the SDK error.
  failureKind:
    "start" | "init_tools" | "tool" | "result" | "process" | "platform" | null
  failureDetail: string | null
  // The cost is an estimate (spec risk R8).
  costUsd: number
  tokens: ApiTokens
  // ISO 8601, in UTC.
  createdAt: string
  startedAt: string | null
  endedAt: string | null
}

export type ApiRunWorkspace = {
  // `live` while the run can still use it, `kept` after a failure or a
  // cancel, `removed` when the volume is gone.
  state: "live" | "kept" | "removed"
  // The time that a kept volume may go. ISO 8601.
  keepUntil: string | null
  // If a retry from the failed step can copy the volume (M4 6.5). `gone`: no
  // volume is left. `over_limit`: the volume is over the disk limit of the
  // agent, so its copy would fail at once. With both, only a retry from the
  // start can run.
  copy: "ok" | "gone" | "over_limit"
}

export type ApiStep = {
  step: number
  kind: "text" | "thinking" | "tool"
  status: "running" | "done" | "error" | "dropped" | "stopped"
  toolName: string | null
  toolUseId: string | null
  // The format of a tool step, from the current definition of its tool.
  // "text" for a tool that the agent no longer has. Null for a text or
  // thinking step.
  output: ApiOutputFormat | null
  durationMs: number | null
  tokens: ApiTokens | null
  costUsd: number | null
}

// POST /api/runs. `input` is the text of the input of the manual trigger.
export type StartRunRequest = { agentId: string; input?: string }
export type RunResponse = { run: ApiRun }
// POST /api/runs/:id/cancel. The run is `cancelled` in the answer.
export type CancelRunResponse = { run: ApiRun }
// POST /api/runs/:id/steer. A running run gets a steer for the running query.
// A waiting run gets a note for the coming answer of the owner. `id` is the id
// of the steer or note event in the event stream.
export type SteerRunRequest = { text: string }
export type SteerRunResponse = { id: string; kind: "steer" | "note" }
// DELETE /api/runs/:id/steer/:steerId. Takes a steer back before the model
// reads it. A 409 after the read, or after the run gave its last answer.
export type RemoveSteerResponse = { id: string; state: "removed" }
// POST /api/runs/:id/retry (spec 5.8). Only a failed run. "step" forks the
// failed session and reuses the steps before the failed step. "start" is a
// new session with the same input. The new run is in the answer, queued.
export type RetryRunRequest = { from: "step" | "start" }
export type RetryRunResponse = { run: ApiRun }
// The trigger detail of a run with the trigger `retry`.
export type ApiRetryDetail = {
  from: "step" | "start"
  retryOfNumber: number
  // The failed step that the new attempt starts at. Null from the start.
  step: number | null
  // The step numbers that the new run copied from the failed run.
  reusedSteps: number[]
}
// A retry of a run: the other end of `retryOf`.
export type ApiRetryLink = { id: string; number: number; state: ApiRunState }
// `retries` lists the retries of this run, oldest first.
export type RunDetailResponse = {
  run: ApiRun
  steps: ApiStep[]
  retries: ApiRetryLink[]
}

// An approval of an `ask` call (spec 5.7). The transcript gets the same
// data from the `approval` and `approval.update` events.
export type ApiApproval = {
  id: string
  runId: string
  // The wait of the run that opened it: 1 for the first wait.
  wait: number
  step: number | null
  toolName: string
  toolUseId: string
  // The input without `reason`.
  input: ApiJson
  reason: string | null
  question: string
  effect: string
  fields: { label: string; value: string }[]
  body: string | null
  // The calls of the turn that this one answer covers.
  calls: number
  uses: number
  state: ApprovalState
  note: string | null
  // ISO 8601, in UTC.
  createdAt: string
  answeredAt: string | null
}

// POST /api/approvals/:id. A 409 for an approval that has an answer, and
// for an approval of a run that ended. The run in the answer is `waiting`.
export type AnswerApprovalRequest = {
  decision: "approve" | "deny"
  note?: string
}
export type AnswerApprovalResponse = { approval: ApiApproval; run: ApiRun }
// Slots that the service did not run because it was down past the catch-up
// window (spec 5.9). One entry for each stop that skipped slots of the agent.
// The feed shows an entry with its reason: the service was down from `from` to
// `to`, and `slotCount` slots fell outside the window.
export type ApiMissedSlots = {
  id: string
  agentId: string
  // "down": the service was down past the window. "skipped": the owner
  // skipped the slot on the Schedule screen.
  cause: "down" | "skipped"
  // ISO 8601, in UTC. The last heartbeat before the stop. For a skipped
  // slot, the time the owner set the skip.
  from: string
  // ISO 8601, in UTC. The start of the service that found the slots. For a
  // skipped slot, the time of the slot.
  to: string
  slotCount: number
  // Local slot keys of the first and the last missed slot, such as
  // "2026-06-11T07:00[Europe/Berlin]".
  firstSlot: string
  lastSlot: string
}

// The filters of the feed (spec 7, Run feed). `all` keeps every entry.
export type ApiFeedFilter = "all" | ApiRunState | "missed"

// Counts over the whole feed of the agent, not over the filtered part. Each
// run counts once, also inside a fold. `missed` counts missed entries (one for
// each stop), not slots. `all` is the number of runs.
export type ApiFeedCounts = Record<ApiFeedFilter, number>

// One entry of the feed, newest first.
// - `run`: one run. A failed or waiting run is open in the UI.
// - `queued`: a queued run. It looks like a scheduled entry with its reason
//   (assumption A9).
// - `fold`: three or more passed runs in a row with the same fold label.
//   `runs` are newest first. The newest entry of the feed never starts a fold.
// - `missed`: slots that the service did not run, with the reason.
export type ApiFeedEntry =
  | { kind: "run"; run: ApiRun }
  | { kind: "queued"; run: ApiRun; reason: string }
  | { kind: "fold"; label: string; runs: ApiRun[] }
  | { kind: "missed"; missed: ApiMissedSlots; reason: string }

// `nextCursor` is the `before` value of the next page, null on the last page.
// `missed` holds the missed entries of the agent, newest first. Only the first
// page (no `before`) carries them. The later pages have an empty list.
// `feed` is built from the runs of this page and the missed entries, then cut
// to the `filter` query (default `all`). `counts` cover all runs of the agent.
export type RunListResponse = {
  runs: ApiRun[]
  nextCursor: number | null
  missed: ApiMissedSlots[]
  feed: ApiFeedEntry[]
  counts: ApiFeedCounts
}

// GET /api/runs: the feed of all agents, the same as RunListResponse with a
// cursor of its own. The query holds `limit`, `before` (the cursor), `filter`
// (as above), `agent` (one agent id) and `trigger` (schedule, webhook, manual
// or retry). The counts cover the runs of the agent and the trigger, with
// every filter. The runs of two agents never fold together. The missed slots
// are those of all agents, or of the one `agent`. They show on the first
// page only, and a `trigger` other than `schedule` hides them.
export type AllRunsResponse = Omit<RunListResponse, "nextCursor"> & {
  // The `before` value of the next page, null on the last page.
  nextCursor: string | null
}

// GET /api/usage (spec 5.10). Every dollar value is a sum of `total_cost_usd`,
// which the SDK calls a client-side estimate (risk R8), so each one carries
// `costIsEstimate`.

// One plan window, from the newest rate_limit_event that named it. Only the
// windows that this stable source gave are here (risk R5): check C2 saw only
// `seven_day`.
export type ApiPlanWindow = {
  // The name in the event, such as "seven_day".
  name: string
  // The used share of the window, a fraction from 0 to 1. It moves in
  // whole-percent steps, and the other sessions of the owner move it too.
  // Null when the event held no value.
  utilization: number | null
  // "allowed", "allowed_warning" or "rejected", as the event gives it.
  status: string
  // ISO 8601, in UTC. Null when the event gave no reset time.
  resetsAt: string | null
  // ISO 8601, in UTC. When the service stored the event.
  sampledAt: string
  // The window reset after the sample, so the value is old.
  expired: boolean
}

export type ApiAgentBudget = {
  agentId: string
  pool: "plan" | "api"
  // The plan pool counts each 7-day window, the API pool each month.
  period: "week" | "month"
  limitUsd: number
  atBudget: ApiAtBudget
  // The sum of the run cost of this agent in this pool in the period.
  spentUsd: number
  costIsEstimate: true
  // ISO 8601, in UTC. The period is [periodStart, periodEnd).
  periodStart: string
  periodEnd: string
  // True when the week is the 7-day window of the plan. False for a month,
  // and for the last 7 days or a week rolled forward from an old window
  // when no current plan window is known.
  periodFollowsPlan: boolean
}

export type ApiStoreEntry = {
  key: string
  value: unknown
  updatedAt: string
  // Who wrote the value last: the owner (the UI or the store command) or the
  // agent (kv.set). Null for a value from before the service kept it.
  writtenBy: "owner" | "agent" | null
}

// GET /api/agents/:id/store (spec 5.14)
export type StoreResponse = { entries: ApiStoreEntry[] }

// POST /api/agents/:id/store (spec 5.14). expectedUpdatedAt is the updatedAt
// of the value the owner read, or null for a new key. A value that changed
// since then gets 409, and the store keeps the newer value.
export type StoreSetRequest = {
  key: string
  value: unknown
  expectedUpdatedAt: string | null
}
export type StoreSetResponse = { entry: ApiStoreEntry }

// DELETE /api/agents/:id/store (spec 5.14). The same check as a set.
export type StoreDeleteRequest = { key: string; expectedUpdatedAt: string }
export type StoreDeleteResponse = { key: string }

export type UsageResponse = {
  plan: {
    windows: ApiPlanWindow[]
    // The safety stop: the used share of a plan window (the owner and the
    // agents together) at which no plan-pool run starts. A fraction.
    ceiling: number
    // The plan-pool runs of all agents in the 7-day period, against the
    // dollar cap that stands for the share of the plan given to the agents.
    agentShare: {
      spentUsd: number
      // AGENT_PLAN_USD_PER_WEEK. Null when the config sets none.
      capUsd: number | null
      costIsEstimate: true
      // ISO 8601, in UTC. The period is [periodStart, periodEnd).
      periodStart: string
      periodEnd: string
      // True when the period is the 7-day window of the plan.
      periodFollowsPlan: boolean
    }
    // The only source in V1. The experimental usage call is not used.
    source: "rate_limit_event"
  }
  api: {
    // The cap of the API pool for the month: API_CREDIT_MONTHLY_USD, 100 by
    // default. At the cap no API-pool run starts.
    monthlyCreditUsd: number
    // The sum of the run cost of the API pool in the month, all agents.
    spentUsd: number
    costIsEstimate: true
    // ISO 8601, in UTC: the calendar month in UTC.
    periodStart: string
    periodEnd: string
  }
  // One entry for each agent of the registry, placeholders left out.
  budgets: ApiAgentBudget[]
}

// The two SSE streams (spec 5.4). Each frame has an `event:` name and a JSON
// `data:` line. Only the stored events of a run have an `id:`, and it is
// their seq, so a delta never moves Last-Event-ID.

// The stored events are the platform events of the runtime. That file holds
// plain types and imports nothing, so the browser build gets no server code.
export type {
  ApprovalEvent,
  ApprovalRequestEvent,
  ApprovalState,
  ApprovalUpdateEvent,
  CostEvent,
  NoteEvent,
  ResultEvent,
  RunStartEvent,
  SteerDropEvent,
  SteerEvent,
  SteerReadEvent,
  SteerRemoveEvent,
  StepEndEvent,
  StepStartEvent,
  StepUsageEvent,
  StoredEvent,
  ToolInputEvent,
  ToolResultEvent,
} from "../runtime/events"

// GET /api/runs/:id/events. The frames are named by `type` and have these
// data shapes:
// - a stored event (`run.start`, `step.start`, `step.end`, `tool.input`, ...):
//   the event with its `seq`, and `id:` is the seq.
//   A `step.start` of a tool step also has `output` (see ApiStepStart), and
//   a `tool.input` can have `limitSec` (see ApiToolInput). The event log
//   stores neither.
//   A stored event of the replay also has `ageMs` (see ApiReplayed).
// - `text.delta` and `thinking.delta`: a delta, with no `id:`.
// - `tool.output`: the output of a running tool call, with no `id:` (see
//   ApiToolOutput).
// - `end`: the last frame. The run reached `succeeded`, `failed` or
//   `cancelled`, and the server closes the stream after it. A client that
//   sees `end` must not connect again.
export type ApiRunDelta = {
  type: "text.delta" | "thinking.delta"
  step: number
  text: string
  // True on the one frame that follows the replay when the client connects
  // in the middle of a block. Its text is the whole text of the block so far,
  // so the client replaces what it has for this step and does not append.
  snapshot?: true
}

// How long ago the log took a stored event, on the clock of the service. Only
// a frame of the replay has it. The UI counts the clock of an open step from
// this age, so a reload does not start the clock again, and the clock of the
// browser does not have to match the clock of the service.
export type ApiReplayed = { ageMs?: number }

// The step.start frame. A tool step has the format of its tool, from the
// current definition, so the UI can open the right block before the result.
export type ApiStepStart = StepStartEvent & {
  seq: number
  output?: ApiOutputFormat
}

// The tool.input frame. A call with a time limit has it in seconds, from the
// current definition of its tool, for the time bar of the live view (M4 8,
// E2). The event log does not store it.
export type ApiToolInput = ToolInputEvent & {
  seq: number
  limitSec?: number
}

// Output that a tool sends while its call runs (M4 6.4). The frames of one
// step are in order, and the client appends each text to the output of the
// step. The result of the call holds the final output, so a client may drop
// these frames once the step ends.
export type ApiToolOutput = {
  type: "tool.output"
  step: number
  toolUseId: string
  text: string
  // True on the one frame that follows the replay when the client connects
  // during the call. Its text is the output so far (at most the last 30 000
  // characters), so the client replaces what it has for this step.
  snapshot?: true
}

export type ApiRunEnd = {
  type: "end"
  state: "succeeded" | "failed" | "cancelled"
}

// GET /api/events.
// - `snapshot`: the first frame. All runs in `queued`, `running`, `waiting`.
// - `run`: a run changed its state. A run that ended has the state of its
//   end, and the client drops it from the live list.
// - `step`: a running run started a step.
export type ApiLiveRun = {
  id: string
  agentId: string
  number: number
  title: string
  state: ApiRunState
  // The step that runs now, when the service knows it.
  step: number | null
  startedAt: string | null
  // A queued run has no start yet, so this is its place in a sort.
  createdAt: string
}

export type ApiLiveSnapshot = { type: "snapshot"; runs: ApiLiveRun[] }
export type ApiLiveRunChange = { type: "run"; run: ApiLiveRun }
export type ApiLiveStep = { type: "step"; runId: string; step: number }
export type ApiLiveFrame = ApiLiveSnapshot | ApiLiveRunChange | ApiLiveStep

// GET /api/machine (spec 7). Sizes are in bytes, times are ISO 8601 in UTC.
// A reading that the host cannot give is null.
export type ApiMachineSample = {
  at: string
  // The load average of 1 minute.
  load1: number
  freeMemoryBytes: number
  diskFreeBytes: number | null
  dbBytes: number | null
  liveRuns: number
  queuedRuns: number
}

export type ApiSandboxes = {
  // The sandboxes that run now, each with the memory that it holds.
  live: { runId: string; memoryMb: number }[]
  // `SANDBOX_MEMORY_TOTAL_MB`.
  memoryTotalMb: number
  // How many sandboxes fit under the memory total: the live ones, and as
  // many more of the largest agent memory as fit beside them.
  fits: number
  // The memory of one sandbox: the smallest and the largest of the agents.
  memoryMb: { min: number; max: number }
  // The disk of the container storage: what the storage holds, and the disk
  // that it sits on. Null when Podman does not answer.
  disk: { usedBytes: number; totalBytes: number; freeBytes: number } | null
}

export type MachineResponse = {
  at: string
  cpu: { cpus: number; load1: number; load5: number; load15: number }
  memory: {
    totalBytes: number
    // The memory that a process can still take, with the file cache counted.
    freeBytes: number
    // The memory of the service process.
    serviceBytes: number
  }
  // The disk of the data folder.
  disk: { totalBytes: number; freeBytes: number } | null
  postgres:
    | {
        up: true
        version: string
        sizeBytes: number
        connections: number
        maxConnections: number
      }
    | {
        up: false
        version: null
        sizeBytes: null
        connections: null
        maxConnections: null
      }
  // Runs in `running` against `LIVE_RUN_LIMIT`.
  runs: { live: number; limit: number }
  // The sandboxes of the runs (M4 8, E5). Null when no agent has a workspace.
  sandboxes: ApiSandboxes | null
  queue: { queued: number; oldestWaitSeconds: number | null }
  uptime: { startedAt: string; seconds: number }
  // Null when the service does not know its version.
  version: string | null
  // The last 24 hours, oldest first, one sample every 5 minutes.
  samples: ApiMachineSample[]
}

// GET /api/schedule and the controls (spec 7).
export type ApiScheduleSlot = {
  // The minute of the slot, ISO 8601 in UTC.
  at: string
  // The local slot key, for example `2026-11-29T07:00[Etc/UTC]`.
  key: string
}

export type ApiSchedule = {
  // `<agent id>-s<index of the trigger>`. The paths of the controls use it.
  id: string
  agentId: string
  cron: string
  timeZone: string
  // The cron in words, with the time zone.
  words: string
  catchUp: string
  catchUpMs: number
  paused: boolean
  // The next slot, also when the owner skipped it.
  next: (ApiScheduleSlot & { skipped: boolean }) | null
  // The next slot that makes a run. Null while the schedule is paused.
  nextRun: ApiScheduleSlot | null
}

export type ApiMissedSlot =
  | {
      // The slots that no run covers (spec 5.9).
      kind: "not_run"
      agentId: string
      slotCount: number
      firstSlot: string
      lastSlot: string
      // The stop of the service: the last heartbeat and the start.
      downFrom: string
      downTo: string
    }
  | {
      // A slot that the queue ran after a restart.
      kind: "ran_late"
      agentId: string
      slot: string
      slotAt: string
      runId: string
      runNumber: number
      startedAt: string
    }
  | {
      // A slot that the owner skipped. It made no run.
      kind: "skipped"
      agentId: string
      slot: string
      slotAt: string
      // The time the owner set the skip.
      skippedAt: string
    }

export type ApiUnscheduled = {
  agentId: string
  triggers: Array<"manual" | "webhook">
}

export type ScheduleResponse = {
  now: string
  schedules: ApiSchedule[]
  // Agents with no schedule, each with the other ways it can start.
  unscheduled: ApiUnscheduled[]
  // The last 7 days, newest first.
  missed: ApiMissedSlot[]
}

// POST /api/schedule/:id/pause, /resume and /skip, and DELETE
// /api/schedule/:id/skip, which takes back the skip of one slot.
export type UnskipRequest = {
  // The local slot key, such as "2026-12-01T07:00[Etc/UTC]".
  slot: string
}
export type ScheduleControlResponse = { schedule: ApiSchedule }

// POST /api/schedule/:id/run: the run has the trigger `schedule` with the
// detail `{ runNow: true, schedule: <id> }`.
export type ScheduleRunResponse = { run: ApiRun }

// GET /api/push/key: the VAPID public key for `pushManager.subscribe`, or
// null when the service has no VAPID keys (push is off).
export type PushKeyResponse = { publicKey: string | null }

// POST /api/push/subscriptions.
export type PushSubscribeResponse = { subscribed: true }

// DELETE /api/push/subscriptions. `removed` is false for an unknown endpoint.
export type PushUnsubscribeResponse = { removed: boolean }
