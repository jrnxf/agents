// The close of the spec issue (ticket loop spec 9). When a list has closed and
// every sub-issue of its spec closed as completed, the service adds one
// comment that lists the merged pull requests, then closes the spec with the
// reason completed. The label stays. A spec with any sub-issue that is open,
// not planned, a duplicate or cancelled stays open, and the console says why.
//
// The state of the work is on the list (migration 0057), so a restart or a
// second tick does nothing more once the spec is settled, and a tick after a
// half done close (the comment is posted, the close is not) posts no second
// comment. The dispatcher calls `settleSpecs` once at the start of each tick.

import {
  listUnsettledSpecs,
  serviceClosedSpec,
  setSpecClose,
  type SpecCloseFailure,
  type SpecCloseState,
  type TicketList,
} from "../db/tickets"
import {
  specCommentMarker,
  SpecWriteDenied,
  SpecWriteFailed,
  type SpecClosed,
  type SpecGitHub,
  type SpecRead,
  type SpecSubIssue,
} from "./github"

import type { Db } from "../db/pool"

export type SpecCloseDeps = {
  db: Db
  github: SpecGitHub
  log: (message: string) => void
}

/** The sentence for an owner who must widen the App. */
export function permissionMessage(specIssue: number): string {
  return `The GitHub App needs the Issues (write) permission to close spec #${specIssue}. The spec stays open until the App has it, or until you close the spec by hand.`
}

/**
 * The sentence for a write that failed for another reason. It names only the
 * stable class of the error (the status of GitHub), so a retry that fails
 * the same way stores the same note. The log line has the details.
 */
export function writeFailedMessage(specIssue: number, error: unknown): string {
  const why =
    error instanceof SpecWriteFailed
      ? `GitHub answered ${error.status}`
      : "the request to GitHub failed"
  return `The service could not close spec #${specIssue}: ${why}. It tries again at the next tick.`
}

/**
 * The sentence for a read of the spec that failed. It names no error, so a
 * read that fails each tick stores the same note. The log has the details.
 */
export function readFailedMessage(specIssue: number): string {
  return `The service could not read spec #${specIssue} on GitHub. It tries again at the next tick.`
}

/**
 * The note of a spec that someone closed outside the service: no close write
 * of the service went through, or GitHub refused each one.
 */
export function closedOnGitHubNote(specIssue: number): string {
  return `Spec #${specIssue} was closed on GitHub, not by the service.`
}

/** The note of a spec that the service closed through an earlier list. */
export function closedByEarlierListNote(specIssue: number): string {
  return `The service closed spec #${specIssue} for an earlier list.`
}

/**
 * The note of a spec that was closed when the list read it, after a write
 * that failed in a way that may still have reached GitHub (a timeout, a 5xx).
 */
export function alreadyClosedNote(specIssue: number): string {
  return `Spec #${specIssue} was already closed.`
}

// Why a sub-issue blocks the close, or null when it closed as completed.
function blocker(sub: SpecSubIssue): string | null {
  if (sub.state === "OPEN") return `#${sub.number} is open`
  if (sub.stateReason === "NOT_PLANNED") {
    return `#${sub.number} closed as not planned`
  }
  if (sub.stateReason === "DUPLICATE") {
    return `#${sub.number} closed as a duplicate`
  }
  return null
}

/**
 * Why the spec stays open, or null when every sub-issue closed as completed.
 * A spec with no sub-issue stays open: the service cannot tell what is done.
 */
export function keepReason(spec: SpecRead, specIssue: number): string | null {
  if (spec.truncated) {
    return `Spec #${specIssue} stays open: it has more sub-issues than the service reads.`
  }
  if (spec.subIssues.length === 0) {
    return `Spec #${specIssue} stays open: it has no sub-issues.`
  }
  const why = spec.subIssues.map(blocker).filter((text) => text !== null)
  if (why.length === 0) return null
  return `Spec #${specIssue} stays open: ${why.slice(0, 5).join(", ")}${
    why.length > 5 ? `, and ${why.length - 5} more` : ""
  }.`
}

/** The one comment on the spec: the merged pull requests, once each. */
export function closeComment(spec: SpecRead, listId: string): string {
  const seen = new Set<number>()
  const lines: string[] = []
  for (const sub of spec.subIssues.toSorted((a, b) => a.number - b.number)) {
    const pull = sub.pullRequest
    if (pull === null || seen.has(pull.number)) continue
    seen.add(pull.number)
    // A zero width space after "@" stops a mention in a title from pinging.
    const title = pull.title.replaceAll("@", "@\u200B")
    lines.push(`- #${pull.number} ${title} (closes #${sub.number})`.trim())
  }
  return [
    "Every ticket of this spec is done, so the service closes it.",
    "",
    lines.length === 0
      ? "No merged pull request closed these tickets."
      : `Merged pull requests:\n\n${lines.join("\n")}`,
    "",
    specCommentMarker(listId),
  ].join("\n")
}

/** The facts of the GitHub writes that a store records. */
type Facts = {
  failure?: SpecCloseFailure
  /** The comment of the service is on the spec. */
  commentPosted?: true
  /** The close request goes out now. */
  closeSent?: true
  /** The service closed the spec, at this time. */
  closedAt?: Date
  /** A read of the spec failed (true), or went through (false). */
  readFailed?: boolean
}

/**
 * Stores the state, the note and the facts of a list, and gives the list as
 * stored. A store that changes nothing writes nothing.
 */
async function store(
  deps: SpecCloseDeps,
  list: TicketList,
  state: SpecCloseState | null,
  note: string | null,
  facts: Facts = {},
): Promise<TicketList> {
  const failure = facts.failure ?? null
  const now = new Date()
  const commentPostedAt = facts.commentPosted === true ? now : undefined
  const closeSentAt = facts.closeSent === true ? now : undefined
  const readFailedAt =
    facts.readFailed === undefined ? undefined : facts.readFailed ? now : null
  if (
    commentPostedAt === undefined &&
    closeSentAt === undefined &&
    readFailedAt === undefined &&
    facts.closedAt === undefined &&
    list.specClose === state &&
    list.specCloseNote === note &&
    list.specCloseFailure === failure
  ) {
    return list
  }
  await setSpecClose(deps.db, list.id, {
    state,
    note,
    failure,
    commentPostedAt,
    closeSentAt,
    closedAt: facts.closedAt,
    readFailedAt,
  })
  return {
    ...list,
    specClose: state,
    specCloseNote: note,
    specCloseFailure: failure,
    specCommentPostedAt: commentPostedAt ?? list.specCommentPostedAt,
    specCloseSentAt: closeSentAt ?? list.specCloseSentAt,
    specClosedAt: facts.closedAt ?? list.specClosedAt,
    specReadFailedAt:
      readFailedAt === undefined ? list.specReadFailedAt : readFailedAt,
  }
}

// One list. Each GitHub write leaves a fact on the list when it happens: the
// comment is on the spec, the close request goes out, the close went
// through. Only a GitHub call is caught: a database error throws, and the
// next tick reads the list and the spec again.
async function settleOne(deps: SpecCloseDeps, list: TicketList): Promise<void> {
  const { github, log } = deps
  const { repository, specIssue } = list
  let spec: SpecRead | null
  try {
    spec = await github.readSpec(repository, specIssue)
  } catch (error) {
    await storeReadFailure(deps, list, error)
    return
  }
  // The read went through: the mark of a failed read goes.
  if (list.specReadFailedAt !== null) {
    list = await store(deps, list, list.specClose, list.specCloseNote, {
      failure: list.specCloseFailure ?? undefined,
      readFailed: false,
    })
  }
  if (spec === null) {
    const note = `Spec #${specIssue} stays open: GitHub has no such issue.`
    await store(deps, list, "kept", note)
    if (list.specCloseNote !== note) log(note)
    return
  }
  // The spec is closed: nothing to write, only who closed it to record.
  if (spec.state === "CLOSED") {
    await storeClosed(deps, list)
    return
  }
  const why = keepReason(spec, specIssue)
  if (why !== null) {
    await store(deps, list, "kept", why)
    // A `kept` list is read again for a while, so say it once.
    if (list.specCloseNote !== why) log(why)
    return
  }

  // A comment write that failed may still have reached GitHub, or its store
  // failed: the read finds the marker of this list, and the service does not
  // post it again. The comment of an earlier list does not count.
  if (
    list.specCommentPostedAt === null &&
    spec.commentedLists.includes(list.id)
  ) {
    list = await store(deps, list, "commented", null, { commentPosted: true })
  }
  if (list.specCommentPostedAt === null) {
    const posted = await attempt(() =>
      github.comment(repository, specIssue, closeComment(spec, list.id)),
    )
    if (!posted.ok) {
      await storeFailure(deps, list, posted.error)
      return
    }
    list = await store(deps, list, "commented", null, { commentPosted: true })
  }
  // The fact of the first request is stored before it goes out: a close
  // whose answer or whose store is lost is then known. A retry keeps the
  // stored answer of the last request (its note and failure), so a retry
  // that fails the same way writes nothing.
  if (list.specCloseSentAt === null) {
    list = await store(deps, list, list.specClose, list.specCloseNote, {
      failure: list.specCloseFailure ?? undefined,
      closeSent: true,
    })
  }
  const closed = await attemptClose(() => github.close(repository, specIssue))
  if (!closed.ok) {
    await storeFailure(deps, list, closed.error)
    return
  }
  // GitHub answers 200 to a close of a closed issue: a person who closed the
  // spec after the read stays its closer.
  if (closed.value.byOther) {
    await store(deps, list, "closed", closedOnGitHubNote(specIssue))
    return
  }
  await store(deps, list, "closed", null, { closedAt: new Date() })
}

/**
 * Records who closed a spec that the read found closed, from the facts
 * alone. A close request went out and no failure is stored (the answer, or
 * the store of the close, was lost): the service closed it, at the time of
 * the first request. The last stored answer is an error that may still have
 * closed it (a timeout, a 5xx): the note says only that the spec was closed.
 * Else another list of the spec closed it after this list closed. Else it
 * closed outside the service: no close request went out (no row from before
 * migration 0061 has one), or GitHub refused it.
 */
async function storeClosed(
  deps: SpecCloseDeps,
  list: TicketList,
): Promise<void> {
  const { repository, specIssue } = list
  const sent = list.specCloseSentAt
  if (sent !== null && list.specCloseFailure === null) {
    await store(deps, list, "closed", null, { closedAt: sent })
    return
  }
  const note = (await serviceClosedSpec(
    deps.db,
    repository,
    specIssue,
    list.closedAt,
  ))
    ? closedByEarlierListNote(specIssue)
    : sent !== null && list.specCloseFailure === "failed"
      ? alreadyClosedNote(specIssue)
      : closedOnGitHubNote(specIssue)
  await store(deps, list, "closed", note)
}

/**
 * Stores a GitHub write that failed. A 403 is `blocked` until the owner acts.
 * Any other failure keeps the state (`commented` once the comment is on the
 * spec, else none), so the next tick tries again.
 */
async function storeFailure(
  deps: SpecCloseDeps,
  list: TicketList,
  error: unknown,
): Promise<void> {
  const { repository, specIssue } = list
  const denied = error instanceof SpecWriteDenied
  const message = denied
    ? permissionMessage(specIssue)
    : writeFailedMessage(specIssue, error)
  await store(
    deps,
    list,
    list.specCommentPostedAt !== null ? "commented" : denied ? "blocked" : null,
    message,
    { failure: denied ? "denied" : "failed" },
  )
  // The next ticks try again, so say it once. The log has the repository and
  // the full error.
  if (list.specCloseNote !== message) {
    deps.log(`${repository}: ${message} (${describe(error)})`)
  }
}

/**
 * Marks a read of the spec that failed, apart from the note and the failure,
 * so a refusal stays on the card. The first failure of a run of them marks
 * and logs. The next ones write and say nothing.
 */
async function storeReadFailure(
  deps: SpecCloseDeps,
  list: TicketList,
  error: unknown,
): Promise<void> {
  if (list.specReadFailedAt !== null) return
  const { repository, specIssue } = list
  await store(deps, list, list.specClose, list.specCloseNote, {
    failure: list.specCloseFailure ?? undefined,
    readFailed: true,
  })
  deps.log(
    `${repository}: ${readFailedMessage(specIssue)} (${describe(error)})`,
  )
}

type Attempt = { ok: true } | { ok: false; error: unknown }

/** Runs the close, and gives its answer or its error instead of a throw. */
async function attemptClose(
  close: () => Promise<SpecClosed>,
): Promise<{ ok: true; value: SpecClosed } | { ok: false; error: unknown }> {
  try {
    return { ok: true, value: await close() }
  } catch (error) {
    return { ok: false, error }
  }
}

/** Runs one GitHub write, and gives its error instead of a throw. */
async function attempt(write: () => Promise<void>): Promise<Attempt> {
  try {
    await write()
    return { ok: true }
  } catch (error) {
    return { ok: false, error }
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Settles the spec issue of each closed list that has not settled it. A
 * failure of one list goes to the log and leaves the next tick to try again.
 * A database error goes to the log too: it never stops the tick.
 */
export async function settleSpecs(deps: SpecCloseDeps): Promise<void> {
  let lists: TicketList[]
  try {
    lists = await listUnsettledSpecs(deps.db)
  } catch (error) {
    deps.log(
      `The service could not list the specs to settle: ${describe(error)}`,
    )
    return
  }
  for (const list of lists) {
    // A database error stops this list, before its next GitHub write. The
    // other lists and the dispatch of the tick go on.
    try {
      await settleOne(deps, list)
    } catch (error) {
      deps.log(
        `${list.repository}: the service could not settle spec #${list.specIssue} (${describe(error)})`,
      )
    }
  }
}
