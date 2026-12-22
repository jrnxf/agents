// The thread host (runner issue 06, runner spec 5.4): it holds one thread,
// with no socket. The line to the app and the line to the hub call it.
//
// One lane for each thread (rule 3). Each command and each call of the
// driver sink is one job of the lane, in the order in which they came. A
// job stages its entries and commits them with the rest of its step in one
// write (rule 2). Only after the commit do the readers see them (rule 1).
// A failed commit stops the host and the agent of its driver: the runner
// core starts the thread again from the store, as after a crash. A job that
// throws after it staged entries counts as a failed commit. A restart check
// that throws leaves the host stopped: the thread takes no command until the
// next start of the runner, so no turn starts while its cut turn has no
// `result` (rule 6).
import {
  decide,
  effortOption,
  type ApprovalEvent,
  type ApprovalUpdateEvent,
  type Command,
  type DeltaEvent,
  type Draft,
  type Entry,
  type KeptCommand,
  type MessageFrom,
  type PrLinkEvent,
  type QuestionEvent,
  type QuestionUpdateEvent,
  type QuestionView,
  type Receipt,
  type Refusal,
  type ResultEvent,
  type RunStartEvent,
  type StoredEventBody,
  type ThreadPlace,
  type ThreadStartEvent,
  type ThreadState,
  type ThreadUpdateEvent,
  type UserMessageEvent,
  emptyTurnEnds,
  firstLine,
  lastTurnFailed,
  noteTurnEntry,
  REFUSAL,
  type ThreadTurnEnds,
  type PlaceWorktree,
  type WorktreeChanges,
  type WorktreeRequest,
} from "@jrnxf/agents/chat/protocol"

import { makeQueue } from "../queue/queue"
import { stoppedResult } from "../queue/types"
import { covers } from "../repositories/path"
import { readLog } from "../restart/read-log"
import {
  RESTART_NOTE,
  RESTART_SUBTYPE,
  restartResult,
  restartRule,
  type TurnEnd,
} from "../restart/rule"
import { LinkHeld } from "../store/store"
import { changesOf, repositoryOf, removeWorktree } from "../worktrees/git"
import {
  defaultWorktreeRoot,
  failureLine,
  makeWorktree,
  type MadeWorktree,
  placeFolder,
  planFromPlace,
  planWorktree,
  worktreeFailedResult,
  type WorktreePlan,
} from "../worktrees/place"
import { makeChangesWatch, type ChangesTiming } from "./changes"
import { endIfSame, type ProcessTable } from "./process"

import type {
  ApprovalAsk,
  ApprovalReply,
  Driver,
  DriverChoice,
  DriverData,
  DriverSink,
  QuestionAnswer,
  QuestionAsk,
  QueueCommand,
  QueueState,
  ResumeFrom,
  TurnOutcome,
} from "../queue/types"
import type { Repositories } from "../repositories/list"
import type { AgentProcess, StepWrite, Store } from "../store/store"

type ThreadCreate = Extract<Command, { type: "thread.create" }>

/** The settings of a thread that its driver reads at each turn. */
export type ThreadSettings = {
  model: string
  permissionMode: string
  effort?: string
}

/** Makes the driver of a thread, for the provider that the thread names. */
export type MakeDriver = (input: {
  thread: string
  provider: string
  place: ThreadPlace
  sink: DriverSink
  /** The saved data of the driver, or null for a new thread. */
  data: DriverData | null
  settings: () => ThreadSettings
}) => Driver

/** What a reader of the thread gets, in the order of the changes. */
export type HostFrame =
  | { type: "entry"; entry: Entry }
  | { type: "state"; state: ThreadState }
  | { type: "delta"; turn: string; delta: DeltaEvent }
  /** The owner deleted the thread. */
  | { type: "gone" }

export type HostReader = (frame: HostFrame) => void

/** The driver factory cannot serve this provider on this runner. */
export class UnknownProvider extends Error {
  constructor(provider: string, reason?: string) {
    super(reason ?? `This runner does not know the provider "${provider}".`)
  }
}

/** The refusals that only the thread host gives. */
export const HOST_REFUSAL = {
  /**
   * The draft holds attachments. No driver sends them until protocol 5.9
   * lands, and a queued draft that the driver rejects jams the thread.
   */
  attachments: "attachments_unsupported",
  /** `option.set` names an option that the thread does not have, or a value that it does not take. */
  option: "option_unknown",
  /** `turn.retry` while a turn runs. */
  turnRuns: "turn_running",
  /** `turn.retry` in a thread with no message. */
  nothingToRetry: "nothing_to_retry",
  /** `thread.create` for a thread that the runner holds. */
  threadExists: "thread_exists",
} as const

export type ThreadHost = {
  readonly thread: string
  /** Does one command. A command with a known id gets its first receipt. */
  command(command: Command): Promise<Receipt>
  /**
   * Runs the restart rule (rule 6), as the first job of the lane. A command
   * that comes during it waits. It resolves when the rule has decided.
   */
  recover(options: { resumeCutTurn: boolean }): Promise<void>
  /**
   * The step of `thread.create` for a new host. A refused create writes
   * nothing, and the host stops.
   */
  create(command: ThreadCreate): Promise<Receipt>
  state(): ThreadState
  /** The turn that runs, or null. */
  turn(): string | null
  /**
   * Asks the owner about an act of a tool handler of the runner, in this
   * thread, as the driver asks about a tool call (tools for threads spec,
   * rule 5). It rejects when the turn ended, and when the card closed with
   * no answer.
   */
  ask(turn: string, request: ApprovalAsk): Promise<ApprovalReply>
  /** Adds a reader. It gives back the call that removes it. */
  subscribe(reader: HostReader): () => void
  /** What the list of threads shows of this thread (protocol 5.8). */
  facts(): ThreadFacts
  /**
   * Links a pull request to the thread in one step: the `pr.link` entry and
   * the pull request row (tools for threads spec 5.9). `read` is the first
   * read of the row. A pull request that the thread has gets no second
   * entry, and the call gives false.
   */
  link(event: PrLinkEvent, read: unknown): Promise<boolean>
  /**
   * Stops the host and the turn of its driver, then waits for the jobs of
   * the lane, so no job writes after it. Later calls throw. It resolves
   * when the turn stopped and the lane is empty.
   */
  close(): Promise<void>
  readonly closed: boolean
  /**
   * A `thread.delete` stops the host. The thread is not failed, so the list
   * shows no change of it until `gone`.
   */
  readonly deleting: boolean
}

export type HostOptions = {
  store: Store
  /**
   * The trust rule (runner spec 5.11). `thread.create` in a folder that it
   * does not trust is refused before any write.
   */
  repositories: Pick<Repositories, "trusted" | "note">
  thread: string
  makeDriver: MakeDriver
  processes: ProcessTable
  /**
   * A step failed, and the host stopped. `stopped` resolves when the agent
   * of the driver stopped: a new host of the thread waits for it, so two
   * agents never run on one session. `recovering`: the step was a part of
   * the restart check, so the thread stays stopped. `resume`: false when the
   * thread must open again without its cut turn (a failed delete).
   */
  onFail?: (failure: {
    error: unknown
    stopped: Promise<void>
    recovering: boolean
    resume: boolean
  }) => void
  /** The state or the log changed. */
  onChange?: () => void
  /**
   * A turn ended with its result, after the commit of that result. It runs
   * before the readers that `onChange` woke get to run, so a wait of a parent
   * that reads the end still covers the child here (tools for threads spec
   * 5.6). A cut turn that the restart rule ends does not call it.
   */
  onTurnEnded?: (turn: string, result: ResultEvent) => void
  /** The title of a thread, for the heading of a message that it sent. */
  titleOf?: (thread: string) => string | undefined
  /** The times of the reads of the changes of the place. A test makes them short. */
  changesTiming?: Partial<ChangesTiming>
  /**
   * The root of new worktrees (runner spec 5.12), `~/.agents/worktrees` by
   * default. A test gives a temporary folder.
   */
  worktreeRoot?: string
}

/**
 * The facts of the log of a thread that its summary shows (protocol 5.8).
 * `seq` is 0 until `thread.start` is in the log.
 */
export type ThreadFacts = {
  title?: string
  archived: boolean
  provider: string
  place: ThreadPlace
  model: string
  parent?: string
  /** The `at` of the first entry, or null for a log with no entry. */
  firstAt: number | null
  /** The `at` of the last entry, or null for a log with no entry. */
  lastAt: number | null
  /** The last `seq` of the log, or 0. */
  seq: number
  /** The changes of the worktree of the thread, after its last turn. */
  worktree?: WorktreeChanges
}

/**
 * The choices of an option, with the value of the thread first when the
 * driver does not list it (a model that the owner named, or a mode of an
 * older driver), so the choices always hold the value. Its name is the
 * value, as nothing else names it.
 */
function withValue(
  choices: readonly DriverChoice[],
  value: string,
): DriverChoice[] {
  const listed = choices.map(({ value, label }) => ({ value, label }))
  if (!listed.some((choice) => choice.value === value))
    listed.unshift({ value, label: value })
  return listed
}

/** The host stopped: after a failed step, a failed restart check, a delete or a close. */
export class HostStopped extends Error {
  constructor(thread: string) {
    super(`The thread host of ${thread} stopped.`)
    this.name = "HostStopped"
  }
}

type Approval = {
  turn: string
  event: ApprovalEvent
  state: "open" | "answered"
  reply?: { resolve(reply: ApprovalReply): void; reject(error: Error): void }
}

type Question = {
  turn: string
  event: QuestionEvent
  state: QuestionView["state"]
  reply?: { resolve(answer: QuestionAnswer): void; reject(error: Error): void }
}

/** The facts of the log that the host needs, kept up to date at each commit. */
type Facts = {
  provider: string
  place: ThreadPlace
  title?: string
  /**
   * The first line of the first `user.message`, the title of a thread with
   * none (thread screens spec 5.2). Empty when that message has no words.
   */
  firstLine?: string
  archived: boolean
  parent?: string
  firstAt: number | null
  lastAt: number | null
  seq: number
  settings: ThreadSettings
  /**
   * The fold of each turn with an entry in the log: its `result`, its stop,
   * its deny and its limit, by the shared fold of the thread view and the
   * owner label.
   */
  ends: ThreadTurnEnds
  approvals: Map<string, Approval>
  questions: Map<string, Question>
  lastRunStart?: RunStartEvent
  lastMessage?: Draft
  /**
   * Who sent the last message, when it was not the owner. A retry sends it
   * again with the same mark, so a notice never reads as the owner's words.
   */
  lastFrom?: MessageFrom
}

function emptyFacts(): Facts {
  return {
    provider: "",
    place: {},
    archived: false,
    firstAt: null,
    lastAt: null,
    seq: 0,
    settings: { model: "", permissionMode: "" },
    ends: emptyTurnEnds(),
    approvals: new Map(),
    questions: new Map(),
  }
}

function observe(facts: Facts, entry: Entry) {
  const event = entry.event as
    | StoredEventBody
    | PrLinkEvent
    | ThreadStartEvent
    | ThreadUpdateEvent
    | UserMessageEvent
  const { turn } = entry
  noteTurnEntry(facts.ends, entry)
  facts.firstAt ??= entry.at
  // A link by branch is the runner's own find, not work of the thread, so
  // an idle thread keeps its place in the sidebar and its age.
  if (event.type !== "pr.link" || event.by !== "branch") {
    facts.lastAt = entry.at
  }
  facts.seq = entry.seq
  switch (event.type) {
    case "thread.start":
      facts.provider = event.provider
      facts.place = event.place
      facts.title = event.title
      facts.parent = event.parent
      facts.settings = {
        model: event.model,
        ...(event.effort ? { effort: event.effort } : {}),
        permissionMode: event.permissionMode,
      }
      return
    case "thread.update":
      if (event.title !== undefined) facts.title = event.title
      if (event.archived !== undefined) facts.archived = event.archived
      if (event.model !== undefined) facts.settings.model = event.model
      if (event.model !== undefined || event.effort !== undefined) {
        if (event.effort) facts.settings.effort = event.effort
        else delete facts.settings.effort
      }
      if (event.permissionMode !== undefined) {
        facts.settings.permissionMode = event.permissionMode
      }
      return
    case "run.start":
      facts.lastRunStart = event
      return
    case "user.message":
      facts.firstLine ??= firstLine(event.text)
      facts.lastMessage = {
        id: event.draftId ?? crypto.randomUUID(),
        text: event.text,
        ...(event.attachments ? { attachments: event.attachments } : {}),
      }
      facts.lastFrom = event.from
      return
    case "approval":
      if (turn !== undefined) {
        facts.approvals.set(event.id, { turn, event, state: "open" })
      }
      return
    case "approval.update": {
      const approval = facts.approvals.get(event.id)
      if (approval) approval.state = "answered"
      return
    }
    case "question":
      if (turn !== undefined) {
        facts.questions.set(event.id, { turn, event, state: "open" })
      }
      return
    case "question.update": {
      const question = facts.questions.get(event.id)
      if (question) question.state = "closed"
      return
    }
  }
}

/**
 * The title of a summary: the newest title of `thread.start` and
 * `thread.update`, else the first line of the first message, as the header
 * of the thread shows it (thread screens spec 5.2). A thread made in the app
 * has no title in its log. None when the thread has neither.
 */
function titleOf(facts: Facts): { title?: string } {
  if (facts.title !== undefined && facts.title.trim() !== "") {
    return { title: facts.title }
  }
  return facts.firstLine ? { title: facts.firstLine } : {}
}

/** The turn has an entry in the log. */
function hasTurn(facts: Facts, turn: string): boolean {
  return facts.ends.turns.has(turn)
}

/** The turn has a `result`. */
function hasEnded(facts: Facts, turn: string): boolean {
  return facts.ends.turns.get(turn)?.result != null
}

/** The turn has a `run.cancel`. */
function wasCancelled(facts: Facts, turn: string): boolean {
  return facts.ends.turns.get(turn)?.cancelled === true
}

function hasAttachments(draft: Draft): boolean {
  return (draft.attachments?.length ?? 0) > 0
}

function refused(command: Command, reason: Refusal): Receipt {
  return { command: command.id, state: "refused", reason }
}

const optionRefusal: Refusal = {
  code: HOST_REFUSAL.option,
  message: "The thread has no such option or value.",
}

const untrustedRefusal: Refusal = {
  code: REFUSAL.folderUntrusted,
  message: "Trust this folder on the Mac first.",
}

const notARepositoryRefusal: Refusal = {
  code: REFUSAL.notARepository,
  message: "A worktree needs a folder in a git repository.",
}

const attachmentsRefusal: Refusal = {
  code: HOST_REFUSAL.attachments,
  message: "This runner sends no attachments to the agent yet.",
}

/** The row of a made worktree, with only the fields of the table. */
function rowOf(made: MadeWorktree) {
  const { main, folder, branch, base } = made
  return { main, folder, branch, base }
}

/** One part of a batch of the driver sink, in the order of the calls. */
type SinkItem =
  | { kind: "event"; turn: string; event: StoredEventBody }
  | { kind: "live"; turn: string; delta: DeltaEvent }
  | { kind: "saved"; data: DriverData }

export function makeThreadHost(options: HostOptions): ThreadHost {
  const { store, thread, processes } = options
  const facts = emptyFacts()
  const kept = new Map<string, KeptCommand>()
  const readers = new Set<HostReader>()
  const changes = watchChanges()
  let closed = false
  let deleting = false
  let last: Promise<unknown> = Promise.resolve()
  let batch: SinkItem[] | null = null
  /**
   * The agent process that the driver table keeps, and the time that it
   * exited, once the driver told it. Each turn of a driver has a process of
   * its own. It stays kept after its turn ended while its group can still
   * exist: Claude Code stays open for a shell in the background. The driver
   * tells the end of the group (`exited`), and the row clears then.
   */
  let agent: { process: AgentProcess; exitedAt: number | null } | null = null
  /**
   * The entries that a step stages before the first entry of the queue: the
   * `thread.start` of a create, or the end of the cut turn of a resume. A
   * step whose queue call wrote nothing stages none of them.
   */
  let prelude: {
    turn?: string
    events: readonly { type: string }[]
    entries?: Entry[]
  } | null = null
  /** The stop of the agent, once the host stopped. */
  let halting: Promise<void> | null = null
  /** The restart check runs. */
  let recovering = false
  const worktreeRoot = options.worktreeRoot ?? defaultWorktreeRoot()
  /** The plan of the worktree of this thread, while it is not made. */
  let worktreePlan: WorktreePlan | null = null
  /** The try of `thread.create`, which its first turn takes. */
  let firstTry: { made: MadeWorktree } | { failed: string } | null = null
  /** A worktree that the next commit writes in the same step (rule 2). */
  let madeWorktree: MadeWorktree | null = null
  /** The turns that ended for a failed worktree, with no turn of the driver. */
  const failedTurns = new Set<string>()
  let worktreeChanges: WorktreeChanges | undefined

  const log = store.log(thread)
  for (const entry of log?.entries ?? []) observe(facts, entry)
  for (const one of store.receipts(thread)) kept.set(one.command.id, one)
  const saved = store.driver(thread)

  const sink: DriverSink = {
    event(turn, event) {
      if (closed) return
      toBatch({ kind: "event", turn, event })
    },
    live(turn, delta) {
      if (closed) return
      toBatch({ kind: "live", turn, delta })
    },
    saved(data) {
      if (closed) return
      toBatch({ kind: "saved", data })
    },
    ended(turn, outcome) {
      if (closed) return
      void serial(() => endTurn(turn, outcome)).catch(() => undefined)
    },
    approval(turn, request) {
      if (closed) return Promise.reject(new HostStopped(thread))
      return new Promise<ApprovalReply>((resolve, reject) => {
        void serial(async () => ask(turn, request, { resolve, reject })).catch(
          (error: unknown) => {
            reject(error instanceof Error ? error : new Error(String(error)))
          },
        )
      })
    },
    question(turn, request) {
      if (closed) return Promise.reject(new HostStopped(thread))
      return new Promise<QuestionAnswer>((resolve, reject) => {
        void serial(async () =>
          askQuestion(turn, request, { resolve, reject }),
        ).catch((error: unknown) => {
          reject(error instanceof Error ? error : new Error(String(error)))
        })
      })
    },
    process(turn, pid) {
      if (closed) return
      // The driver names the turn. `queue.turn()` is still null while the
      // first query of a turn spawns its process: the queue records the
      // turn only when `start` resolves, so the host ended each new Claude
      // Code process at once.
      void serial(() => keepProcess(pid, turn)).catch(() => undefined)
    },
    exited(_turn, pid, end) {
      // The stop of halt() waits for this exit. The host writes nothing
      // after it closed, but the exit still bounds the end of the group.
      if (closed) return exitedWhileHalting(pid, end)
      void serial(async () => processExited(pid, end)).catch(() => undefined)
    },
  }

  let driver: Driver | null = null
  let unavailable: string | undefined
  function loadDriver() {
    try {
      driver = options.makeDriver({
        thread,
        provider: facts.provider,
        place: facts.place,
        sink,
        data: (saved?.data as DriverData | null | undefined) ?? null,
        settings: () => ({ ...facts.settings }),
      })
      unavailable = undefined
    } catch (error) {
      if (!(error instanceof UnknownProvider)) throw error
      unavailable = error.message
    }
  }
  if (log !== null) {
    loadDriver()
    readWorktree()
  }

  function effortFor(model: string, effort = facts.settings.effort) {
    return effortOption(
      driver?.models.find((m) => m.value === model),
      effort,
    )
  }

  function needDriver(): Driver {
    if (driver === null) throw new Error(`The thread ${thread} has no driver.`)
    return driver
  }

  const queue = makeQueue({
    driver: {
      get modes() {
        return needDriver().modes
      },
      get models() {
        return needDriver().models
      },
      // A job that the close lets drain must start no turn: `halt` read the
      // turn once, so nothing would stop it (issue 07, item 1).
      start: async (turn, message) => {
        if (closed) throw new HostStopped(thread)
        // The worktree is made before the driver starts (spec rule 4). A
        // failed step ends the turn with its own result, and the driver
        // gets no call.
        const failed = await prepareWorktree()
        if (failed !== null) {
          failedTurns.add(turn)
          sink.ended(turn, { result: worktreeFailedResult(failed) })
          return
        }
        return needDriver().start(turn, message)
      },
      resume: async (turn, data, note) => {
        if (closed) throw new HostStopped(thread)
        return needDriver().resume(turn, data, note)
      },
      steer: (turn, message) => needDriver().steer(turn, message),
      stop: (turn) =>
        failedTurns.has(turn) ? Promise.resolve() : needDriver().stop(turn),
    },
    append(turn, event) {
      // The create stages `thread.start` only when its first message
      // started, so a refused create stages nothing.
      if (prelude !== null && prelude.entries === undefined) {
        const { turn: own, events } = prelude
        prelude.entries = events.map((event) => append(own, event))
      }
      return store.lane(thread).append(turn, event)
    },
    from: {
      // The turn comes from the restart outcome (recover), never from the
      // saved queue.
      turn: null,
      queued: store.queue(thread)?.queued ?? [],
      kept: [...kept.values()],
    },
    ...(options.titleOf === undefined ? {} : { titleOf: options.titleOf }),
  })
  let queueState: QueueState = {
    turn: null,
    queued: store.queue(thread)?.queued ?? [],
  }

  // One job at a time, in the order of the calls (rule 3). A job that
  // throws does not stop the jobs after it, unless it staged entries: then
  // the step failed, and the host stops as after a failed commit (rule 2).
  function serial<T>(work: () => Promise<T>): Promise<T> {
    // A job after the open batch closes it: a later sink call goes after
    // this job.
    batch = null
    const result = last.then(async () => {
      if (closed) throw new HostStopped(thread)
      try {
        return await work()
      } catch (error) {
        if (!closed) {
          const lane = store.lane(thread)
          if (lane.staged > 0) {
            lane.abort()
            fail(error)
          }
        }
        throw error
      }
    })
    last = result.catch(() => undefined)
    return result
  }

  function toBatch(item: SinkItem) {
    if (batch !== null) {
      batch.push(item)
      return
    }
    const items: SinkItem[] = [item]
    void serial(() => flush(items)).catch(() => undefined)
    batch = items
  }

  function emit(frame: HostFrame) {
    for (const reader of readers) reader(frame)
  }

  function state(): ThreadState {
    const effort = effortFor(facts.settings.model)
    const turn = queueState.turn
    const waiting = [
      ...facts.approvals.values(),
      ...facts.questions.values(),
    ].some((wait) => wait.state === "open" && wait.turn === turn)
    return {
      ...(unavailable !== undefined && { reason: unavailable }),
      state:
        turn !== null
          ? waiting
            ? "waiting"
            : "running"
          : unavailable !== undefined || lastTurnFailed(facts.ends)
            ? "failed"
            : "idle",
      can: {
        send: { whileBusy: "queue", interrupt: true },
        cancel: turn !== null,
        approvals: true,
        attachments: false,
      },
      options: [
        {
          id: "permissionMode",
          label: "Mode",
          value: facts.settings.permissionMode,
          choices: withValue(
            driver?.modes.modes ?? [],
            facts.settings.permissionMode,
          ),
        },
        {
          id: "model",
          label: "Model",
          value: facts.settings.model,
          choices: withValue(driver?.models ?? [], facts.settings.model),
        },
        ...(effort ? [effort] : []),
      ],
      queued: queueState.queued,
      ...changesField(),
    }
  }

  /**
   * The changes of the place (thread protocol spec 5.3). They read beside
   * the lane, and only while a reader has the stream open, so they never
   * hold a turn. A new list sends the state again. Not in the log.
   */
  function watchChanges() {
    return makeChangesWatch({
      folder: () => facts.place.folder,
      changed: () => {
        if (!closed) emit({ type: "state", state: state() })
      },
      ...(options.changesTiming ? { timing: options.changesTiming } : {}),
    })
  }

  function changesField(): Pick<ThreadState, "changes"> {
    const now = changes.current()
    return now === null ? {} : { changes: now }
  }

  /**
   * Stops the host and the agent of its driver: the turn that the driver
   * runs, then the kept process group when `group` is true or when no turn
   * runs. The turn comes
   * from the queue, which knows a turn that a failed commit did not write.
   * The sink takes no call from here on, except the exit of the agent
   * (`exitedWhileHalting`), which the end of its group reads.
   */
  function halt({ group }: { group: boolean }): Promise<void> {
    closed = true
    changes.stop()
    halting ??= (async () => {
      for (const approval of facts.approvals.values()) {
        approval.reply?.reject(new HostStopped(thread))
        approval.reply = undefined
      }
      for (const question of facts.questions.values()) {
        question.reply?.reject(new HostStopped(thread))
        question.reply = undefined
      }
      const running = queue.turn()
      if (running !== null && driver !== null && !failedTurns.has(running)) {
        await driver.stop(running).catch(() => undefined)
      }
      // The stop above waited for the exit of the agent of a running
      // turn. The process of an ended turn can still run, for a shell in
      // the background, and ends here, also at a close: no turn of the
      // runner owns it any more. A close keeps the row for the restart
      // check, as it writes nothing.
      const own = group || running === null ? agent : null
      if (own !== null) {
        agent = null
        await endAgent(own).catch(() => false)
      }
    })()
    return halting
  }

  function fail(error: unknown, { resume = true } = {}): never {
    const stopped = halt({ group: true })
    options.onFail?.({ error, stopped, recovering, resume })
    throw error
  }

  /**
   * Commits the staged entries and the rest of the step in one write, then
   * shows them to the readers. A failed commit stops the host.
   */
  function commit(
    step: StepWrite,
    staged: readonly Entry[],
    after: readonly HostFrame[] = [],
  ) {
    const made = madeWorktree
    try {
      store
        .lane(thread)
        .commit(made === null ? step : { ...step, worktree: rowOf(made) })
    } catch (error) {
      // A refused link wrote nothing, and the lane goes on: no failure.
      if (error instanceof LinkHeld) throw error
      fail(error)
    }
    madeWorktree = null
    for (const entry of staged) observe(facts, entry)
    if (staged.some((entry) => entry.event.type === "tool.result")) {
      changes.toolResult()
    }
    if (step.queue) queueState = step.queue
    for (const entry of staged) emit({ type: "entry", entry })
    for (const frame of after) emit(frame)
    emit({ type: "state", state: state() })
    options.onChange?.()
  }

  function append(turn: string | undefined, event: { type: string }): Entry {
    return store.lane(thread).append(turn, event)
  }

  /** A driver event of a turn that ended or that the owner cancelled is dropped. */
  function turnIsLive(turn: string) {
    return !hasEnded(facts, turn) && !wasCancelled(facts, turn)
  }

  async function flush(items: SinkItem[]) {
    if (batch === items) batch = null
    const staged: Entry[] = []
    const after: HostFrame[] = []
    let data: DriverData | undefined
    for (const item of items) {
      if (item.kind === "saved") {
        data = item.data
        continue
      }
      if (!turnIsLive(item.turn)) continue
      if (item.kind === "live") {
        after.push({ type: "delta", turn: item.turn, delta: item.delta })
        continue
      }
      // The result comes through `ended` only.
      if (item.event.type === "result") continue
      staged.push(append(item.turn, item.event))
    }
    if (staged.length === 0 && data === undefined && after.length === 0) {
      return
    }
    if (staged.length === 0 && data === undefined) {
      for (const frame of after) emit(frame)
      return
    }
    // A delta goes only to the readers, after the entries before it.
    commit(data === undefined ? {} : { driver: { data } }, staged, after)
  }

  /** The approval updates that close each open approval of a turn. */
  function closeApprovals(turn: string): ApprovalUpdateEvent[] {
    const events: ApprovalUpdateEvent[] = []
    for (const approval of facts.approvals.values()) {
      if (approval.turn !== turn || approval.state !== "open") continue
      approval.reply?.reject(new Error("The approval closed with no answer."))
      approval.reply = undefined
      events.push({
        type: "approval.update",
        id: approval.event.id,
        state: "cancelled",
        note: null,
      })
    }
    return events
  }

  /** The question updates that close each open question of a turn. */
  function closeQuestions(turn: string): QuestionUpdateEvent[] {
    const events: QuestionUpdateEvent[] = []
    for (const question of facts.questions.values()) {
      if (question.turn !== turn || question.state !== "open") continue
      question.reply?.reject(new Error("The question closed with no answer."))
      question.reply = undefined
      events.push({
        type: "question.update",
        id: question.event.id,
        state: "cancelled",
        answers: null,
      })
    }
    return events
  }

  async function endTurn(turn: string, outcome: TurnOutcome) {
    if (!hasTurn(facts, turn) || hasEnded(facts, turn)) return
    const staged: Entry[] = []
    // The result is the last event of its turn: each open approval and
    // question of the turn closes before it (runner spec 5.5).
    for (const event of [...closeApprovals(turn), ...closeQuestions(turn)]) {
      staged.push(append(turn, event))
    }
    // A cancel that the queue wrote while the driver gave its result: the
    // log says that the owner stopped the turn, so the result says it too,
    // with the spend that it shows (runner spec 5.3).
    const result = wasCancelled(facts, turn)
      ? stoppedResult(outcome.result)
      : outcome.result
    staged.push(append(turn, result))
    // The agent process stays kept after its turn: a shell that it started
    // in the background belongs to the session, as in Claude Code (runner
    // spec 5.5). The driver tells the end of its group. The process of the
    // next turn, a delete, a failed step, a close or the restart check ends
    // it before.
    // Staged after the result, so the next turn's `user.message` has a
    // higher seq. One write holds both (rule 2).
    const step = await queue.ended(turn)
    staged.push(...step.entries)
    commit({ queue: step.state, recoveries: 0 }, staged)
    changes.turnEnded()
    readWorktree()
    options.onTurnEnded?.(turn, result)
  }

  async function ask(
    turn: string,
    request: ApprovalAsk,
    reply: NonNullable<Approval["reply"]>,
  ) {
    if (!turnIsLive(turn) || queueState.turn !== turn) {
      reply.reject(new Error("The turn of the approval has ended."))
      return
    }
    const event: ApprovalEvent = {
      ...request,
      type: "approval",
      id: crypto.randomUUID(),
      state: "pending",
    }
    const entry = append(turn, event)
    commit({}, [entry])
    const approval = facts.approvals.get(event.id)
    if (approval) approval.reply = reply
  }

  async function askQuestion(
    turn: string,
    request: QuestionAsk,
    reply: NonNullable<Question["reply"]>,
  ) {
    if (!turnIsLive(turn) || queueState.turn !== turn) {
      reply.reject(new Error("The turn of the question has ended."))
      return
    }
    const event: QuestionEvent = {
      ...request,
      type: "question",
      id: crypto.randomUUID(),
      state: "pending",
    }
    const entry = append(turn, event)
    commit({}, [entry])
    const question = facts.questions.get(event.id)
    if (question) question.reply = reply
  }

  async function keepProcess(pid: number, turn: string) {
    const startedAt = await processes.startedAt(pid)
    if (startedAt === null) return
    const process = { group: pid, startedAt }
    // Its turn ended before it came, so no turn keeps it, and it ends now.
    // Its leader ran at the read above, so `now` bounds its group.
    if (hasEnded(facts, turn)) {
      await endIfSame(processes, process, { until: Date.now() }).catch(
        () => false,
      )
      return
    }
    // The kept process of a turn before ends first. The driver ended it
    // before it started this one, so this end finds only what it left.
    const before = agent
    if (before !== null && before.process.group !== process.group) {
      agent = null
      await endAgent(before).catch(() => false)
    }
    agent = { process, exitedAt: null }
    commit({ driver: { process } }, [])
  }

  /**
   * Ends the group of a kept agent process. While its leader runs, the
   * group can grow until now, and `endIfSame` reads that. After the leader
   * exited, the bound is its exit, once the driver told it. With no exit
   * known, the bound is the restart margin (runner spec 5.5), not now: an
   * idle thread can keep a row for hours, and a span to now could take a
   * reused group id of another process.
   */
  function endAgent(own: { process: AgentProcess; exitedAt: number | null }) {
    return endIfSame(
      processes,
      own.process,
      own.exitedAt === null ? {} : { until: own.exitedAt },
    )
  }

  /**
   * The exit of the agent process while the host halts. The host writes
   * nothing now, so the row of the driver table stays for the restart
   * check. halt() ends what the group left, bounded by the exit, and a group
   * that is gone needs no end.
   */
  function exitedWhileHalting(pid: number, end: { at: number; gone: boolean }) {
    if (agent === null || agent.process.group !== pid) return
    agent = end.gone ? null : { ...agent, exitedAt: end.at }
  }

  /**
   * The driver saw the agent process exit and ended its group. A group that
   * cannot exist any more leaves the driver table, so no later end, and no
   * restart check, spans the time after it. A group with a process left
   * stays kept, with the exit as its bound.
   */
  function processExited(pid: number, end: { at: number; gone: boolean }) {
    if (agent === null || agent.process.group !== pid) return
    if (!end.gone) {
      agent = { ...agent, exitedAt: end.at }
      return
    }
    agent = null
    commit({ driver: { process: null } }, [])
  }

  function view() {
    const approvals = new Map<string, "open" | "answered" | "closed">()
    for (const [id, approval] of facts.approvals) {
      // An approval of a turn that ended or that the owner cancelled takes
      // no answer: the driver already told the agent that it got none.
      approvals.set(id, turnIsLive(approval.turn) ? approval.state : "closed")
    }
    const questions = new Map<string, QuestionView>()
    for (const [id, question] of facts.questions) {
      // A question of a turn that ended or that the owner cancelled takes no
      // answer: the driver already told the agent that it got none.
      questions.set(id, {
        state: turnIsLive(question.turn) ? question.state : "closed",
        questions: question.event.questions,
      })
    }
    return { turn: queueState.turn, approvals, questions }
  }

  /** Keeps a receipt that changed nothing else, as one step of its own. */
  function keepReceipt(command: Command, receipt: Receipt) {
    kept.set(command.id, { command, receipt })
    commit({ receipt: { command, receipt } }, [])
  }

  async function runQueue(
    command: Command,
    queued: QueueCommand,
  ): Promise<Receipt> {
    const taken = await queue.take(queued)
    // The receipt names the command that the owner sent.
    const receipt = { ...taken.receipt, command: command.id }
    kept.set(command.id, { command, receipt })
    commit({ receipt: { command, receipt }, queue: taken.state }, taken.entries)
    return receipt
  }

  async function run(command: Command): Promise<Receipt> {
    const decided = decide(kept, view(), command)
    if (decided !== null && decided.kind !== "new") {
      if (decided.kind === "again" || decided.kind === "reused") {
        return decided.receipt
      }
      keepReceipt(command, decided.receipt)
      return decided.receipt
    }
    if (
      unavailable !== undefined &&
      (command.type === "message.send" || command.type === "turn.retry")
    ) {
      loadDriver()
      if (unavailable !== undefined) {
        const receipt = refused(command, {
          code: "provider_unavailable",
          message: unavailable,
        })
        keepReceipt(command, receipt)
        return receipt
      }
    }
    switch (command.type) {
      case "thread.create":
        return refused(command, {
          code: HOST_REFUSAL.threadExists,
          message: "The runner holds this thread already.",
        })
      case "message.send":
        if (hasAttachments(command.draft)) {
          const receipt = refused(command, attachmentsRefusal)
          keepReceipt(command, receipt)
          return receipt
        }
        return runQueue(command, command)
      case "queue.remove":
      case "turn.cancel":
        return runQueue(command, command)
      case "turn.retry": {
        if (queueState.turn !== null) {
          const receipt = refused(command, {
            code: HOST_REFUSAL.turnRuns,
            message: "A turn runs. Cancel it before a retry.",
          })
          keepReceipt(command, receipt)
          return receipt
        }
        const message = facts.lastMessage
        if (message === undefined) {
          const receipt = refused(command, {
            code: HOST_REFUSAL.nothingToRetry,
            message: "The thread has no message to start again.",
          })
          keepReceipt(command, receipt)
          return receipt
        }
        return runQueue(command, {
          id: command.id,
          thread,
          type: "message.send",
          draft: { ...message, id: crypto.randomUUID() },
          how: "auto",
          ...(facts.lastFrom === undefined ? {} : { from: facts.lastFrom }),
        })
      }
      case "approval.answer": {
        const approval = facts.approvals.get(command.approval)
        // decide() refused an unknown or an answered approval.
        if (approval === undefined) throw new Error("No approval.")
        const answer = command.answer
        const allowed =
          answer === "approve" ||
          (typeof answer === "object" &&
            (approval.event.options ?? []).some(
              (o) => o.id === answer.option && o.kind.startsWith("allow"),
            ))
        const event: ApprovalUpdateEvent = {
          type: "approval.update",
          id: approval.event.id,
          state: allowed ? "approved" : "denied",
          note: command.note ?? null,
        }
        const entry = append(approval.turn, event)
        const receipt: Receipt = {
          command: command.id,
          state: "accepted",
          seq: entry.seq,
        }
        kept.set(command.id, { command, receipt })
        commit({ receipt: { command, receipt } }, [entry])
        const reply = approval.reply
        approval.reply = undefined
        reply?.resolve({
          answer:
            typeof answer === "string" ? answer : { option: answer.option },
          ...(command.note === undefined ? {} : { note: command.note }),
        })
        return receipt
      }
      case "question.answer": {
        const question = facts.questions.get(command.question)
        // decide() refused an unknown or a closed question, and replies that
        // do not fit it.
        if (question === undefined) throw new Error("No question.")
        const answer = command.answer
        const event: QuestionUpdateEvent =
          answer === "skip"
            ? {
                type: "question.update",
                id: question.event.id,
                state: "skipped",
                answers: null,
              }
            : {
                type: "question.update",
                id: question.event.id,
                state: "answered",
                answers: answer.answers,
              }
        const entry = append(question.turn, event)
        const receipt: Receipt = {
          command: command.id,
          state: "accepted",
          seq: entry.seq,
        }
        kept.set(command.id, { command, receipt })
        commit({ receipt: { command, receipt } }, [entry])
        const reply = question.reply
        question.reply = undefined
        reply?.resolve(answer === "skip" ? "skip" : { answers: answer.answers })
        return receipt
      }
      case "option.set": {
        const modes = driver?.modes.modes ?? []
        const models = driver?.models ?? []
        // A model of the list, the default ("") among them, or any other
        // name that the agent may take.
        const known =
          (command.option === "effort" &&
            effortFor(facts.settings.model)?.choices.some(
              (choice) => choice.value === command.value,
            )) ||
          (command.option === "permissionMode" &&
            modes.some((mode) => mode.value === command.value)) ||
          (command.option === "model" &&
            (command.value.trim() !== "" ||
              models.some((model) => model.value === command.value)))
        if (!known) {
          const receipt = refused(command, optionRefusal)
          keepReceipt(command, receipt)
          return receipt
        }
        const event: ThreadUpdateEvent = {
          type: "thread.update",
          [command.option]: command.value,
        }
        if (command.option === "model") {
          const effort = effortFor(command.value)?.value
          if (effort) event.effort = effort
        }
        return writeUpdate(command, event, {})
      }
      case "thread.update": {
        const event: ThreadUpdateEvent = {
          type: "thread.update",
          ...(command.title === undefined ? {} : { title: command.title }),
          ...(command.archived === undefined
            ? {}
            : { archived: command.archived }),
        }
        return writeUpdate(
          command,
          event,
          command.archived === undefined ? {} : { archived: command.archived },
        )
      }
      case "thread.delete": {
        // The turn, the kept process group and each wait for an answer
        // end first. The receipt stays, so a retry gets it (protocol rule 6).
        deleting = true
        await halt({ group: true })
        const receipt: Receipt = { command: command.id, state: "accepted" }
        try {
          store.deleteThread(thread, { command, receipt })
        } catch (error) {
          deleting = false
          // The rows stay, so the thread opens again from the store, as
          // after a failed commit, and a retry of the delete can run. The
          // owner asked to end the thread, so its cut turn does not resume.
          fail(error, { resume: false })
        }
        emit({ type: "gone" })
        options.onChange?.()
        return receipt
      }
    }
  }

  function writeUpdate(
    command: Command,
    event: ThreadUpdateEvent,
    step: StepWrite,
  ): Receipt {
    const entry = append(undefined, event)
    const receipt: Receipt = {
      command: command.id,
      state: "accepted",
      seq: entry.seq,
    }
    kept.set(command.id, { command, receipt })
    commit({ ...step, receipt: { command, receipt } }, [entry])
    return receipt
  }

  /** The live worktree that holds a folder, of any thread, or undefined. */
  function worktreeHolding(folder: string) {
    return store
      .worktrees()
      .find((row) => row.removedAt === null && covers(row.folder, folder))
  }

  /**
   * Makes the worktree of the thread before a turn starts, when its place
   * names one that no row holds yet: the first turn, a retry after a failed
   * step, or the first turn after a restart. It gives the line of a failed
   * step, or null. A made worktree waits in `madeWorktree` for the commit
   * of the step.
   */
  async function prepareWorktree(): Promise<string | null> {
    const { folder, worktree } = facts.place
    if (worktree === undefined || folder === undefined) return null
    if (madeWorktree !== null || store.worktree(thread) !== null) return null
    if (worktreeHolding(folder) !== undefined) return null
    const tried = firstTry
    firstTry = null
    if (tried !== null) {
      if ("failed" in tried) return tried.failed
      madeWorktree = tried.made
      return null
    }
    worktreePlan ??= planAgain()
    if (worktreePlan === null) {
      return "The runner cannot read the worktree of this thread."
    }
    try {
      madeWorktree = await makeWorktree(worktreePlan)
      return null
    } catch (error) {
      return failureLine(error)
    }
  }

  /** The plan from the place and the kept create, after a restart. */
  function planAgain(): WorktreePlan | null {
    const { folder, branch, worktree } = facts.place
    if (folder === undefined || branch === undefined || !worktree) return null
    let request: WorktreeRequest | undefined
    for (const { command } of kept.values()) {
      if (command.type === "thread.create") request = command.worktree
    }
    return planFromPlace({
      folder,
      branch,
      worktree,
      request,
      root: worktreeRoot,
    })
  }

  /**
   * Reads the changes of the worktree of the thread beside the lane, so a
   * slow git never holds a turn. The summary shows them (runner spec 5.12).
   */
  function readWorktree() {
    const row = store.worktree(thread)
    if (closed || row === null || row.removedAt !== null) return
    void changesOf(row.folder).then(
      (read) => {
        if (closed) return
        worktreeChanges = { ...read, removed: false }
        options.onChange?.()
      },
      () => undefined,
    )
  }

  /**
   * The place of a thread with `worktree` (runner spec 5.12): the folder
   * must be in a work tree of git whose main checkout has a mark. The new
   * place holds the folder of the worktree, its branch and the main
   * checkout. It gives a refusal, or the place and the plan.
   */
  async function worktreePlace(
    command: ThreadCreate,
    folder: string,
    request: WorktreeRequest,
  ): Promise<
    { refusal: Refusal } | { place: ThreadPlace; plan: WorktreePlan }
  > {
    const found = await repositoryOf(folder).catch(() => null)
    if (found === null) return { refusal: notARepositoryRefusal }
    // The session reads its settings, hooks and MCP servers from the main
    // checkout, so the main checkout needs the mark, not only the folder.
    const main = options.repositories.trusted(found.main)
    if (main === null) return { refusal: untrustedRefusal }
    try {
      const plan = await planWorktree({
        main,
        top: found.top,
        folder,
        request,
        firstLine: firstLine(command.message.text),
        root: worktreeRoot,
      })
      const worktree: PlaceWorktree = { main }
      const { repository } = command.place
      const place: ThreadPlace = {
        ...(repository === undefined ? {} : { repository }),
        folder: placeFolder(plan),
        branch: plan.branch,
        worktree,
      }
      return { place, plan }
    } catch (error) {
      return {
        refusal: {
          code: notARepositoryRefusal.code,
          message: failureLine(error),
        },
      }
    }
  }

  async function create(command: ThreadCreate): Promise<Receipt> {
    // The trust check comes first, before any write (runner spec 5.11). It
    // holds for a command from the app, the hub and a tool alike. A place
    // with no folder runs in the home folder with the user settings only,
    // and needs no mark. The place keeps the real path that the check
    // read, so the check and the run use the same folder.
    // A device never names the main checkout of a place: it sets where the
    // session reads its hooks. The runner takes it from its own rows only.
    const { worktree: _named, ...asked } = command.place
    let place: ThreadPlace = asked
    const request = command.worktree
    if (request !== undefined && place.folder === undefined) {
      closed = true
      return refused(command, notARepositoryRefusal)
    }
    if (place.folder !== undefined) {
      const real = options.repositories.trusted(place.folder)
      if (real === null) {
        closed = true
        return refused(command, untrustedRefusal)
      }
      place = { ...place, folder: real }
    }
    if (hasAttachments(command.message)) {
      closed = true
      return refused(command, attachmentsRefusal)
    }
    if (request !== undefined && place.folder !== undefined) {
      const planned = await worktreePlace(command, place.folder, request)
      if ("refusal" in planned) {
        closed = true
        return refused(command, planned.refusal)
      }
      place = planned.place
      worktreePlan = planned.plan
    } else if (place.folder !== undefined) {
      // A thread in the folder of a worktree, as a child that shares the
      // place of its parent, reads its settings from the main checkout too.
      const row = worktreeHolding(place.folder)
      if (row !== undefined) {
        place = { ...place, worktree: { main: row.main, base: row.base } }
      }
    }
    const start: ThreadStartEvent = {
      type: "thread.start",
      ...(command.title === undefined ? {} : { title: command.title }),
      runner: command.runner,
      place,
      provider: command.provider,
      model: command.model,
      permissionMode: command.permissionMode,
      ...(command.parent === undefined ? {} : { parent: command.parent }),
    }
    facts.provider = command.provider
    facts.place = place
    facts.settings = {
      model: command.model,
      permissionMode: command.permissionMode,
    }
    driver = options.makeDriver({
      thread,
      provider: command.provider,
      place,
      sink,
      data: null,
      settings: () => ({ ...facts.settings }),
    })
    const effort = effortFor(command.model, command.effort)?.value
    if (command.effort && command.effort !== effort) {
      closed = true
      return refused(command, optionRefusal)
    }
    if (effort) {
      start.effort = effort
      facts.settings.effort = effort
    }
    // The first try runs after each refusal of the create, so a refused
    // create leaves no worktree. The first turn takes its outcome. The
    // commit of the base goes in the place of `thread.start`, so a retry
    // uses the same commit.
    if (worktreePlan !== null) {
      try {
        firstTry = { made: await makeWorktree(worktreePlan) }
      } catch (error) {
        firstTry = { failed: failureLine(error) }
      }
      const base = worktreePlan.baseCommit
      if (base !== undefined && place.worktree !== undefined) {
        place.worktree.base = base
      }
    }
    prelude = { events: [start] }
    // The first message is a `message.send` with the id of the create, so
    // its `user.message` names the command that sent it.
    const taken = await queue.take({
      id: command.id,
      thread,
      type: "message.send",
      draft: command.message,
      how: "auto",
      ...(command.from === undefined ? {} : { from: command.from }),
    })
    const first = prelude.entries?.[0]
    prelude = null
    if (taken.receipt.state === "refused" || first === undefined) {
      // Nothing ran. The thread does not exist, so a retry runs again. A
      // worktree that the first try made goes too.
      closed = true
      const made =
        madeWorktree ?? (firstTry && "made" in firstTry ? firstTry.made : null)
      madeWorktree = null
      firstTry = null
      if (made !== null) await removeWorktree(made).catch(() => undefined)
      return { ...taken.receipt, command: command.id }
    }
    const staged = [first, ...taken.entries]
    const receipt = { ...taken.receipt, command: command.id }
    kept.set(command.id, { command, receipt })
    commit(
      {
        create: {
          logId: crypto.randomUUID(),
          provider: command.provider,
          place,
        },
        receipt: { command, receipt },
        queue: taken.state,
      },
      staged,
    )
    // A trusted folder that is not on the list joins it, with no mark of
    // its own. The list is not a part of the step: a failed read of the
    // remote never fails the thread. A worktree adds its main checkout.
    const listed = place.worktree?.main ?? place.folder
    if (listed !== undefined) {
      void options.repositories.note(listed).catch(() => {})
    }
    return receipt
  }

  /** The fields of the runner's `run.start` of a resumed turn. */
  function resumeFrom(data: DriverData): ResumeFrom | null {
    const from = facts.lastRunStart
    if (from === undefined) return null
    const sessionId =
      typeof data.sessionId === "string" ? data.sessionId : from.sessionId
    return { model: from.model, tools: from.tools, sessionId }
  }

  /** Stages the events that end one turn of the restart plan. */
  function stage(end: TurnEnd | undefined): Entry[] {
    return (end?.events ?? []).map((event) => append(end?.turn, event))
  }

  async function recover({ resumeCutTurn }: { resumeCutTurn: boolean }) {
    // The agent process left from before ends first, so a resume never runs
    // a second agent on the session of the first one.
    const leftover = store.driver(thread)
    if (leftover?.process) await endIfSame(processes, leftover.process)
    agent = null

    const entries = store.log(thread)?.entries ?? []
    const data = (leftover?.data ?? null) as DriverData | null
    const recoveries =
      store.threads().find((row) => row.id === thread)?.recoveries ?? 0
    const plan = restartRule({
      ...readLog(entries),
      recoveries,
      resumeCutTurn: resumeCutTurn && unavailable === undefined,
      hasDriverData: data !== null,
    })
    const ends = new Map<string, TurnEnd>(
      plan.writes.map((write) => [write.turn, write]),
    )

    // Each output is one step (rule 2). The cancel already started the next
    // queued message, so `end` writes only the result.
    for (const turn of plan.end) {
      commit({ driver: { process: null } }, stage(ends.get(turn)))
    }
    const ran = plan.ran
    if (ran.kind === "none") {
      commit({ queue: queueState, driver: { process: null } }, [])
      return
    }
    if (ran.kind === "wait") {
      commit(
        { queue: queueState, driver: { process: null } },
        stage(ends.get(ran.turn)),
      )
      return
    }
    // A resume counts in a write of its own, before the driver call, so a
    // crash inside the resume still counts toward the limit.
    store.setRecoveries(thread, recoveries + 1)
    const from = data === null ? null : resumeFrom(data)
    // The rule resumes only with saved data and a `run.start`.
    if (data === null || from === null) throw new Error("No session.")
    // The end of the cut turn goes before the `run.start` of the new one.
    const end = ends.get(ran.turn)
    prelude = { turn: ran.turn, events: end?.events ?? [] }
    let step: Awaited<ReturnType<typeof queue.resume>>
    let before: Entry[]
    try {
      step = await queue.resume(crypto.randomUUID(), data, RESTART_NOTE, from)
    } finally {
      before = prelude.entries ?? []
      prelude = null
    }
    // A stop came during the check, and the guard refused the resume. The
    // cut turn stays cut, so the next start resumes it (issue 07, item 1).
    if (step.error !== undefined && closed) return
    if (step.error !== undefined) {
      // The driver refused the resume, so no turn runs: the cut turn waits
      // for the owner, as with no session to resume.
      const events = (end?.events ?? []).map((event) =>
        event.type === "result"
          ? restartResult(RESTART_SUBTYPE.noSession)
          : event,
      )
      commit(
        { queue: step.state, driver: { process: null } },
        stage(end && { turn: end.turn, events }),
      )
      return
    }
    commit({ queue: step.state, driver: { process: null } }, [
      ...before,
      ...step.entries,
    ])
  }

  return {
    thread,
    command: (command) => serial(() => run(command)),
    recover: (input) =>
      serial(async () => {
        recovering = true
        try {
          await recover(input)
        } catch (error) {
          // A failed check leaves the host stopped (rule 6). A resume that
          // started before the throw stops too.
          if (!closed) {
            const lane = store.lane(thread)
            if (lane.staged > 0) lane.abort()
            await halt({ group: true })
          }
          throw error
        } finally {
          recovering = false
        }
      }),
    create: (command) => serial(() => create(command)),
    state,
    turn: () => queueState.turn,
    ask: (turn, request) => sink.approval(turn, request),
    facts: () => ({
      ...titleOf(facts),
      archived: facts.archived,
      provider: facts.provider,
      place: facts.place,
      model: facts.settings.model,
      ...(facts.parent === undefined ? {} : { parent: facts.parent }),
      firstAt: facts.firstAt,
      lastAt: facts.lastAt,
      seq: facts.seq,
      ...(worktreeChanges === undefined ? {} : { worktree: worktreeChanges }),
    }),
    link: (event, read) =>
      serial(async () => {
        // GitHub names a repository in any case: the row keeps one form.
        const linked = { ...event, repository: event.repository.toLowerCase() }
        const { repository, number, by } = linked
        const known = store
          .pullRequests(thread)
          .some((row) => row.repository === repository && row.number === number)
        if (known || facts.seq === 0) return false
        // A link by branch during a turn shows in that turn.
        const turn =
          by === "branch" ? (queueState.turn ?? undefined) : undefined
        const entry = append(turn, linked)
        // A link by branch never takes a pull request that a thread holds
        // (spec section 6, item 9). The store checks it in the write.
        const exclusive = by === "branch"
        try {
          commit({ pullRequest: { repository, number, by, read, exclusive } }, [
            entry,
          ])
        } catch (error) {
          if (error instanceof LinkHeld) return false
          throw error
        }
        return true
      }),
    subscribe(reader) {
      readers.add(reader)
      changes.open()
      return () => {
        if (readers.delete(reader)) changes.leave()
      }
    },
    // The stop of the runner. A turn that runs stops, and its driver ends
    // its group. The kept group of an ended turn ends in `halt`: Claude
    // Code can stay open for a shell in the background, and no turn would
    // stop it. The row stays for the restart check, as after a crash. The wait for the lane goes here, not in
    // `halt`: a delete and a failed check call `halt` from inside a lane
    // job, which would then wait for itself (issue 07, item 1).
    close: async () => {
      await halt({ group: false })
      await last
      // A driver call that was in flight at the close can still start a
      // turn, after `halt` read the turn. It stops here.
      const late = queue.turn()
      if (late !== null && driver !== null && !failedTurns.has(late)) {
        await driver.stop(late).catch(() => undefined)
      }
    },
    get closed() {
      return closed
    },
    get deleting() {
      return deleting
    },
  }
}
