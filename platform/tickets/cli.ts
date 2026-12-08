// The ticket list commands, for the owner and for the session that ran
// `/to-tickets` (ticket loop spec 5.1, 7). They work in the process, as the
// store command does, so they need the database and the agents of ./agents.
//
//   agents tickets propose <owner/repo> <spec issue> <issue>...
//   agents tickets list [--state pending|approved|denied|closed]
//
// platform/cli.ts runs them.

import { listTicketLists, type TicketList } from "../db/tickets"
import { proposeTicketList } from "./propose"

import type { Db } from "../db/pool"
import type { PickModel } from "../model-pick/router"
import type { NotificationChannel } from "../notify/channel"
import type { Registry } from "../registry"
import type { TicketReader } from "./github"

export const ticketsUsage = `Usage:
  agents tickets propose <owner/repo> <spec issue> <issue>...
  agents tickets list [--state pending|approved|denied|closed]`

/** The outcome of one command: the text to print and the exit code. */
export type TicketsCommandResult = { output: string; code: 0 | 1 }

const states = ["pending", "approved", "denied", "closed"] as const

function fail(output: string): TicketsCommandResult {
  return { output, code: 1 }
}

// "#12" and "12" both name issue 12.
function issueNumber(text: string): number | null {
  const match = /^#?(\d+)$/.exec(text)
  return match ? Number(match[1]) : null
}

function describe(list: TicketList): string {
  const head = `${list.id}  ${list.state} v${list.version}  ${list.repository}  spec #${list.specIssue}  ${list.createdAt.toISOString()}`
  const tickets = list.items.map((item) => {
    const blockers = item.blockedBy.map((blocker) =>
      blocker.repository.toLowerCase() === list.repository.toLowerCase()
        ? `#${blocker.number}`
        : `${blocker.repository}#${blocker.number}`,
    )
    const after = blockers.length > 0 ? `  (after ${blockers.join(", ")})` : ""
    const cancelled = item.cancelledAt ? "  cancelled" : ""
    const stopped = item.stopReason
      ? `  changed since approval: ${item.stopReason}`
      : ""
    return `  #${item.issueNumber}  ${item.title}${after}${cancelled}${stopped}`
  })
  return [head, ...tickets].join("\n")
}

export async function runTicketsCommand(
  args: readonly string[],
  deps: {
    db: Db
    registry: Registry
    /** With none, the GitHub App is not set up and propose fails. */
    reader?: TicketReader
    /** The router of the picks of the tickets (model pick spec 6). */
    pickModel?: PickModel
    channel?: NotificationChannel
    log?: (message: string) => void
  },
): Promise<TicketsCommandResult> {
  const [command, ...rest] = args

  if (command === "list") {
    let state: (typeof states)[number] | undefined
    if (rest.length > 0) {
      const [flag, value, ...extra] = rest
      const picked = states.find((name) => name === value)
      if (flag !== "--state" || picked === undefined || extra.length > 0) {
        return fail(ticketsUsage)
      }
      state = picked
    }
    const lists = await listTicketLists(deps.db, { state })
    if (lists.length === 0) return { output: "No ticket lists.", code: 0 }
    return { output: lists.map(describe).join("\n\n"), code: 0 }
  }

  if (command === "propose") {
    const [repository, spec, ...issues] = rest
    if (repository === undefined || spec === undefined || issues.length === 0) {
      return fail(ticketsUsage)
    }
    const numbers = [spec, ...issues].map(issueNumber)
    const bad = [spec, ...issues].filter((_, i) => numbers[i] === null)
    if (bad.length > 0) {
      return fail(`Not an issue number: ${bad.join(", ")}.`)
    }
    if (deps.reader === undefined) {
      return fail(
        "The GitHub App is not set up, so the service cannot read the issues.",
      )
    }
    const [specIssue, ...ticketNumbers] = numbers as number[]
    const result = await proposeTicketList(
      { ...deps, reader: deps.reader },
      { repository, specIssue: specIssue as number, issues: ticketNumbers },
    )
    if (!result.proposed) {
      return fail(["The list is refused:", ...result.reasons].join("\n"))
    }
    return {
      output: `Proposed. The list waits for the owner's answer.\n\n${describe(result.list)}`,
      code: 0,
    }
  }

  return fail(ticketsUsage)
}
