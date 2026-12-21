// The part of the runner core that child threads need beyond the tools
// (tools for threads spec, section 5.6): the notice to a parent when a child
// ends a turn, the notices that a crash lost (build plan, gap 15), the cancel
// of the children of a deleted parent, the waits that cover a child, and the
// count of agent messages in a row (gap 16).
//
// A notice is a `message.send` with `how: auto` and `from`, so it reads as a
// notice row, never as the owner's words. Its command id comes from its cause
// (`notice:<child>:<turn>`), so a second send gets the first receipt (rule 8).

import { causeId } from "../tools/ids"
import { NOTICE_ANSWER_CHARS, oneLine } from "../tools/limits"
import { turnAnswer } from "../tools/read"

import type {
  Command,
  Entry,
  Receipt,
  ResultEvent,
  ThreadSummary,
} from "@jrnxf/agents/chat/protocol"

export type ChildDeps = {
  threads(): ThreadSummary[]
  log(thread: string): Entry[] | null
  /** In process: the only path that may carry `from`. */
  command(command: Command): Promise<Receipt>
  /** True when the thread kept a receipt of the command. */
  hasReceipt(thread: string, command: string): boolean
  /** A log line of the runner. It never holds text of a thread. */
  note?: (line: string) => void
}

export type Children = {
  /**
   * A `thread.wait` of `parent` covers these threads until the call that
   * this gives back: a child that ends a turn then sends no notice.
   */
  cover(parent: string, threads: readonly string[]): () => void
  /**
   * The agent messages in a row that led to this turn: 0 for a turn that a
   * message of the owner (or a resume) started.
   */
  chain(thread: string, turn: string): number
  /** The command `command` is an agent message at this place of a chain. */
  chained(command: string, chain: number): void
  /** Counts one `thread.send` of the turn, and gives the count. */
  sent(turn: string): number
  /** A turn of a thread ended with its result. */
  turnEnded(thread: string, turn: string, result: ResultEvent): void
  /** The owner deleted a thread: the turn of each child that runs stops. */
  deleted(parent: string): void
  /**
   * Sends each notice that a crash lost: the last child turn that ended
   * before this start of the runner, with no receipt of its notice in the
   * parent, and no stored result of a wait of the parent that gave its end.
   */
  recover(startedAt: number): Promise<void>
}

/** The text of a notice. The title and the answer are text of an agent. */
export function noticeText(
  title: string | undefined,
  result: Pick<ResultEvent, "status" | "subtype">,
  answer: string | null,
): string {
  const name = JSON.stringify(oneLine(title ?? "") || "Untitled")
  const body =
    answer === null || answer.trim() === ""
      ? "(no answer)"
      : answer.length > NOTICE_ANSWER_CHARS
        ? `${answer.slice(0, NOTICE_ANSWER_CHARS)}… (cut)`
        : answer
  return result.status === "success"
    ? `Child thread ${name} finished: ${body}`
    : `Child thread ${name} ended with no success (${result.subtype}): ${body}`
}

/**
 * True when the parent got the end of the child from a `thread.wait`: a
 * stored tool result after `at` that gives the state of the child. A wait
 * covers its children, so no notice went for them.
 */
function waited(parent: readonly Entry[], child: string, at: number): boolean {
  const named = `"thread":${JSON.stringify(child)}`
  return parent.some((entry) => {
    if (entry.at <= at || entry.event.type !== "tool.result") return false
    const output = (entry.event as { output?: unknown }).output
    return (
      typeof output === "string" &&
      output.includes('"timedOut"') &&
      output.includes(named)
    )
  })
}

export function makeChildren(deps: ChildDeps): Children {
  const note = deps.note ?? ((line: string) => console.log(line))
  /** For each parent, the count of waits that cover each child. */
  const covers = new Map<string, Map<string, number>>()
  /** The place in a chain of each agent message, by its command id. */
  const chains = new Map<string, number>()
  /** The `thread.send` calls of each turn that runs. */
  const sends = new Map<string, number>()

  function covered(parent: string, child: string): boolean {
    return (covers.get(parent)?.get(child) ?? 0) > 0
  }

  /** The command of the `user.message` that started a turn, or null. */
  function startOf(thread: string, turn: string): string | null {
    for (const entry of deps.log(thread) ?? []) {
      if (entry.turn !== turn || entry.event.type !== "user.message") continue
      const command = (entry.event as { command?: unknown }).command
      return typeof command === "string" ? command : null
    }
    return null
  }

  function chain(thread: string, turn: string): number {
    const command = startOf(thread, turn)
    return command === null ? 0 : (chains.get(command) ?? 0)
  }

  function send(
    child: ThreadSummary,
    parent: string,
    turn: string,
    result: Pick<ResultEvent, "status" | "subtype">,
    place: number,
  ) {
    const id = causeId(`notice:${child.id}:${turn}`)
    const answer = turnAnswer(deps.log(child.id) ?? [], turn)
    chains.set(id, place + 1)
    const command: Command = {
      id,
      thread: parent,
      type: "message.send",
      draft: { id, text: noticeText(child.title, result, answer) },
      how: "auto",
      // A notice comes from no tool call of the child.
      from: { kind: "thread", thread: child.id, toolUseId: "" },
    }
    return deps.command(command).then(
      (receipt) => {
        if (receipt.state === "refused") {
          note(
            `The notice of the child thread ${child.id} was refused: ${receipt.reason.code}.`,
          )
        }
      },
      (error: unknown) => {
        note(
          `The notice of the child thread ${child.id} failed: ${error instanceof Error ? error.name : "error"}.`,
        )
      },
    )
  }

  return {
    cover(parent, threads) {
      const own = covers.get(parent) ?? new Map<string, number>()
      covers.set(parent, own)
      for (const thread of threads) own.set(thread, (own.get(thread) ?? 0) + 1)
      let released = false
      return () => {
        if (released) return
        released = true
        for (const thread of threads) {
          const count = (own.get(thread) ?? 0) - 1
          if (count > 0) own.set(thread, count)
          else own.delete(thread)
        }
        if (own.size === 0 && covers.get(parent) === own) covers.delete(parent)
      }
    },
    chain,
    chained(command, place) {
      chains.set(command, place)
    },
    sent(turn) {
      const count = (sends.get(turn) ?? 0) + 1
      sends.set(turn, count)
      return count
    },
    turnEnded(thread, turn, result) {
      sends.delete(turn)
      const started = startOf(thread, turn)
      const place = started === null ? 0 : (chains.get(started) ?? 0)
      if (started !== null) chains.delete(started)
      const summaries = deps.threads()
      const child = summaries.find((one) => one.id === thread)
      const parent = child?.parent
      if (child === undefined || parent === undefined) return
      if (!summaries.some((one) => one.id === parent)) return
      if (covered(parent, thread)) return
      void send(child, parent, turn, result, place)
    },
    deleted(parent) {
      for (const child of deps.threads()) {
        if (child.parent !== parent || child.turn === undefined) continue
        const turn = child.turn
        void deps
          .command({
            id: causeId(`cancel:${parent}:${child.id}:${turn}`),
            thread: child.id,
            type: "turn.cancel",
            turn,
          })
          .catch(() => {
            note(`The cancel of the child thread ${child.id} failed.`)
          })
      }
    },
    async recover(startedAt) {
      const summaries = deps.threads()
      const known = new Set(summaries.map((one) => one.id))
      const lost: Promise<void>[] = []
      for (const child of summaries) {
        const parent = child.parent
        if (parent === undefined || !known.has(parent)) continue
        // Only the last turn before this start: a crash loses at most the
        // notice of the turn that ended last.
        let last: Entry | undefined
        for (const entry of deps.log(child.id) ?? []) {
          if (entry.event.type === "result" && entry.at < startedAt) {
            last = entry
          }
        }
        const turn = last?.turn
        if (last === undefined || turn === undefined) continue
        if (deps.hasReceipt(parent, causeId(`notice:${child.id}:${turn}`))) {
          continue
        }
        if (waited(deps.log(parent) ?? [], child.id, last.at)) continue
        lost.push(send(child, parent, turn, last.event as ResultEvent, 0))
      }
      await Promise.all(lost)
    },
  }
}
