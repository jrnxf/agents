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
export function closeComment(spec: SpecRead): string {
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
    specCommentMarker,
  ].join("\n")
}

async function store(
  deps: SpecCloseDeps,
  list: TicketList,
  state: SpecCloseState | null,
  note: string | null,
  options: { failure?: SpecCloseFailure; closedByService?: boolean } = {},
): Promise<void> {
  const failure = options.failure ?? null
  if (
    list.specClose === state &&
    list.specCloseNote === note &&
    list.specCloseFailure === failure
  ) {
    return
  }
  await setSpecClose(deps.db, list.id, {
    state,
    note,
    failure,
    closedByService: options.closedByService,
  })
}

// One list.
async function settleOne(deps: SpecCloseDeps, list: TicketList): Promise<void> {
  const { github, log } = deps
  const { repository, specIssue } = list
  let spec: SpecRead | null
  try {
    spec = await github.readSpec(repository, specIssue)
  } catch (error) {
    log(
      `The service could not read spec #${specIssue} of ${repository}: ${describe(error)}`,
    )
    return
  }
  if (spec === null) {
    const note = `Spec #${specIssue} stays open: GitHub has no such issue.`
    await store(deps, list, "kept", note)
    if (list.specCloseNote !== note) log(note)
    return
  }
  // The spec is closed: nothing to write, only the note to choose.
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

  // True once the comment is on the spec, so a later failure never stores a
  // state that posts the comment again. Only a GitHub write is caught here:
  // a database error throws, and the next tick reads the list again.
  let commented = list.specClose === "commented"
  // A comment write that failed may still have reached GitHub: the read
  // finds its marker, and the service does not post it again.
  if (!commented && spec.commented) {
    await store(deps, list, "commented", null)
    commented = true
    list = {
      ...list,
      specClose: "commented",
      specCloseNote: null,
      specCloseFailure: null,
    }
  }
  if (!commented) {
    const posted = await attempt(() =>
      github.comment(repository, specIssue, closeComment(spec)),
    )
    if (!posted.ok) {
      await storeFailure(deps, list, false, posted.error)
      return
    }
    commented = true
    try {
      await store(deps, list, "commented", null)
    } catch (error) {
      // The close goes on: its own store records the comment, so a blip of
      // the database here does not post the comment twice.
      log(
        `${repository}: the service could not store the comment on spec #${specIssue} (${describe(error)})`,
      )
    }
    list = {
      ...list,
      specClose: "commented",
      specCloseNote: null,
      specCloseFailure: null,
    }
  }
  const closed = await attempt(() => github.close(repository, specIssue))
  if (!closed.ok) {
    await storeFailure(deps, list, commented, closed.error)
    return
  }
  await store(deps, list, "closed", null, { closedByService: true })
}

/**
 * The note of a list that finds its spec closed. A list at `commented` with
 * no failure got as far as the close: the close went through and its store
 * failed, so the service closed it. Otherwise another list of the spec may
 * have closed it. A write that failed may still have reached GitHub, so its
 * note is neutral. A spec with no write of the service on it, or only
 * refused ones, was closed outside the service.
 */
async function storeClosed(
  deps: SpecCloseDeps,
  list: TicketList,
): Promise<void> {
  const { repository, specIssue } = list
  if (list.specClose === "commented" && list.specCloseFailure === null) {
    await store(deps, list, "closed", null, { closedByService: true })
    return
  }
  const note = (await serviceClosedSpec(deps.db, repository, specIssue))
    ? closedByEarlierListNote(specIssue)
    : list.specCloseFailure === "failed"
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
  commented: boolean,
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
    commented ? "commented" : denied ? "blocked" : null,
    message,
    { failure: denied ? "denied" : "failed" },
  )
  // The next ticks try again, so say it once. The log has the repository and
  // the full error.
  if (list.specCloseNote !== message) {
    deps.log(`${repository}: ${message} (${describe(error)})`)
  }
}

type Attempt = { ok: true } | { ok: false; error: unknown }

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
 * It throws only when the database fails.
 */
export async function settleSpecs(deps: SpecCloseDeps): Promise<void> {
  for (const list of await listUnsettledSpecs(deps.db)) {
    await settleOne(deps, list)
  }
}
