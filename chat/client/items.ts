// The items of a transcript as plain data: a segment of a session, as turns
// with the other events of the session between them. The transcript part of
// the chat registry shows these items. No React and no DOM, so `bun test`
// covers it.
import { buildTurns, placeSteps, type Turn, type TurnsInput } from "./turns"

import type { AttachmentRef, SessionEvent, UserMessageEvent } from "../protocol"
import type { StreamStep } from "./run-stream"
import type { SessionSegment } from "./session-stream"

/** A file that a message of the user sent. */
export type ChatFile = {
  id: string
  name: string
  kind: "image" | "file"
  bytes: number
  /** The host removed its bytes. */
  removed?: true
  /**
   * An object URL of the image in this browser. A message that the host did
   * not take yet shows the image from it, with no wait for the network.
   */
  preview?: string
}

/** A line between two parts of the chat, as the start of a run. */
export type MarkerItem = { type: "marker"; id: string; text: string }

/**
 * A message of the user. `note` says why the model did not get the message.
 */
export type UserItem = {
  type: "user"
  id: string
  text: string
  note?: string
  /** The files that the message sent, in order. Unset for none. */
  files?: ChatFile[]
}

/**
 * One model call and its tool calls. `failedStep` is in the turn. `past`
 * marks a turn of an earlier part of the chat: it shows no live card.
 */
export type TurnItem = {
  type: "turn"
  id: string
  turn: Turn
  failedStep: number | null
  past?: true
}

/**
 * An event of a host event kind, as an item of its own type. The host gives
 * a renderer for the type.
 */
export type EventItem = { type: string; id: string; event: SessionEvent }

/** The kinds that the transcript shows with no renderer of the host. */
export type CoreItem = MarkerItem | UserItem | TurnItem

/**
 * An item of the transcript. A host adds kinds of its own, each with a
 * renderer. `marker`, `user` and `turn` have the shapes above.
 */
export type ChatItem = { type: string; id: string }

/** An item of the host, after the newest main step when it came. */
export type PlacedItem<I> = { afterStep: number | null; item: I }

function isUserMessage(event: SessionEvent): event is UserMessageEvent {
  return event.type === "user.message"
}

/** The files of a message, as a field to spread. None gives no field. */
export function filesOf(files: readonly AttachmentRef[] | undefined): {
  files?: ChatFile[]
} {
  if (files === undefined || files.length === 0) return {}
  return {
    files: files.map(({ id, name, kind, bytes }) => ({
      id,
      name,
      kind,
      bytes,
    })),
  }
}

/**
 * How an event of the session shows when the host gives no mapping: a user
 * message as a user item, any other event as an item of its own type.
 */
export function eventItem(
  event: SessionEvent,
  id: string,
): UserItem | EventItem {
  if (isUserMessage(event)) {
    return { type: "user", id, text: event.text, ...filesOf(event.attachments) }
  }
  return { type: event.type, id, event }
}

export type SessionItemsInput<I extends ChatItem> = {
  /** The segment. Only its view and its events are read. */
  segment: Pick<SessionSegment, "id" | "view" | "items">
  /** The segment goes on: the turn of its last run runs to now. */
  live: boolean
  now: number
  /**
   * The turns of the segment, when the host built them with `buildTurns`.
   * Unset: they are built here, one run at a time.
   */
  turns?: readonly Turn[]
  /** The result sentence of the last run, when it passed. */
  finished?: string | null
  /** A step that stays a line of its own, as a call with its card. */
  keepApart?: TurnsInput["keepApart"]
  /** The step where the segment failed, or null. Its turn holds it. */
  failedStep?: number | null
  /** Each turn of the segment is history: it shows no live card. */
  past?: boolean
  /**
   * How an event of the segment shows, with the id the item gets. Null: it
   * does not show. Unset: `eventItem`, for a host whose items are
   * `UserItem | EventItem`.
   */
  item?: (event: SessionEvent, id: string) => I | null
  /**
   * True for an event that starts a new run of the model in the segment,
   * as a message to it does. Unset: a user message. The turn before such an
   * event ends with its last step, so a wait between two runs counts in no
   * turn.
   */
  startsRun?: (event: SessionEvent) => boolean
  /** Items of the host that are not session events, placed by step. */
  extra?: readonly PlacedItem<I>[]
}

type PlacedTurn = { turn: Turn; past: boolean }

/** The turns of each run of the segment, the runs cut at `cuts`. */
function runTurns<I extends ChatItem>(
  input: SessionItemsInput<I>,
  main: StreamStep[],
  subagentOf: TurnsInput["subagentOf"],
  cuts: readonly number[],
): PlacedTurn[] {
  const { view } = input.segment
  const bounds = [...cuts, Infinity]
  return bounds.flatMap((to, i) => {
    const from = bounds[i - 1] ?? -Infinity
    const steps = main.filter((s) => s.step > from && s.step <= to)
    if (steps.length === 0) return []
    const last = to === Infinity
    // The start of the log belongs to its first run, and its end to its last.
    const turns = buildTurns({
      view: {
        steps,
        waits: view.waits,
        startedAt: i === 0 ? view.startedAt : null,
        endedAt: last ? view.endedAt : null,
      },
      subagentOf,
      live: input.live && last,
      now: input.now,
      finished: last ? (input.finished ?? null) : null,
      keepApart: input.keepApart,
    })
    // A run that another run follows is history.
    return turns.map((turn) => ({ turn, past: input.past === true || !last }))
  })
}

/**
 * The items of one segment of a session, in order: the items that came
 * before the first step, then each turn with the items that came after one
 * of its steps.
 *
 * A host with one log has several runs of the model in one segment, each
 * after a message. The turns are built one run at a time, so the last turn
 * of a run ends with its last step, and the wait for the next message counts
 * in no turn.
 */
export function sessionItems(
  input: SessionItemsInput<UserItem | EventItem>,
): (UserItem | EventItem | TurnItem)[]
export function sessionItems<I extends ChatItem>(
  input: SessionItemsInput<I> & { item: SessionItemsInput<I>["item"] & {} },
): (I | TurnItem)[]
export function sessionItems<I extends ChatItem>(
  input: SessionItemsInput<I>,
): (I | TurnItem)[] {
  const { segment } = input
  // The first overload is the only one with no `item`, and there `I` is
  // `UserItem | EventItem`.
  const toItem =
    input.item ??
    (eventItem as unknown as (event: SessionEvent, id: string) => I | null)
  const startsRun = input.startsRun ?? isUserMessage
  const prefix = segment.id === "" ? "" : `${segment.id}-`
  const placed: PlacedItem<I>[] = []
  const cuts = new Set<number>()
  for (const [index, { event, afterStep }] of segment.items.entries()) {
    if (afterStep !== null && startsRun(event)) cuts.add(afterStep)
    const item = toItem(event, `${prefix}event-${index}`)
    if (item !== null) placed.push({ afterStep, item })
  }
  placed.push(...(input.extra ?? []))

  let turns: PlacedTurn[]
  if (input.turns !== undefined) {
    const past = input.past === true
    turns = input.turns.map((turn) => ({ turn, past }))
  } else {
    // The turns are the model calls of the main model. A step of a subagent
    // shows on the rail of its Agent call.
    const { main, subagentOf } = placeSteps(segment.view.steps)
    turns = runTurns(
      input,
      main,
      subagentOf,
      [...cuts].toSorted((a, b) => a - b),
    )
  }

  const failedStep = input.failedStep ?? null
  const where = (test: (afterStep: number | null) => boolean) =>
    placed.filter((p) => test(p.afterStep)).map((p) => p.item)
  const items: (I | TurnItem)[] = where((after) => after === null)
  for (const [i, { turn, past }] of turns.entries()) {
    const first = turn.steps[0]?.step ?? 0
    // An item after a step of this turn, or after a step that the stream
    // has not shown yet, sits after the turn.
    const next = turns[i + 1]?.turn.steps[0]?.step ?? Infinity
    const failed = turn.steps.some((s) => s.step === failedStep)
    items.push({
      type: "turn",
      id: turn.id,
      turn,
      failedStep: failed ? failedStep : null,
      ...(past ? { past: true as const } : {}),
    })
    items.push(
      ...where((after) => after !== null && after >= first && after < next),
    )
  }
  return items
}
