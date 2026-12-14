// The rules of a finding and a sighting (findings spec 5.1, 5.2 and 5.7).
// The tools and the API both check here, so the two refuse the same things
// with the same words. Each message tells the caller what to change: a model
// reads it as a tool error, a person as an HTTP 400.

import { repositoryPattern } from "../define"
import { findingLimits } from "./limits"

/** A finding or a sighting that the rules refuse. The message says what to change. */
export class FindingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "FindingError"
  }
}

export type FindingState = "open" | "known" | "fixed"

export const findingStates: readonly FindingState[] = ["open", "known", "fixed"]

/** A report as a caller sends it, before the check. */
export type FindingReport = {
  kind: string
  repository?: string | null
  signature: string
  title: string
  pullRequest?: number | null
  commit?: string | null
  url?: string | null
  detail?: string | null
}

/** A report after the check: the key in its stored form. */
export type CheckedFindingReport = {
  kind: string
  repository: string | null
  signature: string
  title: string
  pullRequest: number | null
  commit: string | null
  url: string | null
  detail: string | null
}

/** A change of a finding as a caller sends it. Null clears a note or a link. */
export type FindingUpdate = {
  state?: string
  note?: string | null
  link?: string | null
}

export type CheckedFindingUpdate = {
  state?: FindingState
  note?: string | null
  link?: string | null
}

const kindPattern = /^[a-z0-9]+(-[a-z0-9]+)*$/
const commitPattern = /^[0-9a-f]{40}$/
const lineBreak = /[\n\r]/

/** The length in characters, as Postgres counts it. */
function chars(text: string): number {
  return [...text].length
}

/**
 * The stored form of a signature: trimmed, with each run of white space
 * folded to one space. The case stays, and nothing else is removed: a
 * version number such as 1.0.154 is part of the fact.
 */
export function foldSignature(signature: string): string {
  return signature.trim().replaceAll(/\s+/g, " ")
}

function checkUrl(field: string, url: string): string {
  if (chars(url) > findingLimits.urlChars) {
    throw new FindingError(
      `The ${field} has ${chars(url)} characters. The limit is ${findingLimits.urlChars}.`,
    )
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new FindingError(
      `The ${field} is not a URL. Give one https URL, or leave it out.`,
    )
  }
  if (parsed.protocol !== "https:") {
    throw new FindingError(`The ${field} must start with https://.`)
  }
  return url
}

function checkKey(report: FindingReport): {
  kind: string
  repository: string | null
  signature: string
} {
  const { kind } = report
  if (!kindPattern.test(kind) || chars(kind) > findingLimits.kindChars) {
    throw new FindingError(
      `The kind ${JSON.stringify(kind)} is not kebab-case of 1 to ${findingLimits.kindChars} characters, such as "flake" or "ci-failure".`,
    )
  }
  const repository = report.repository ?? null
  if (repository !== null && !repositoryPattern.test(repository)) {
    throw new FindingError(
      `The repository ${JSON.stringify(repository)} is not "owner/name". Leave it out for a finding of no repository.`,
    )
  }
  const signature = foldSignature(report.signature)
  if (signature === "") {
    throw new FindingError(
      "The signature is empty. Give what stays the same when the fact comes back, such as a test name.",
    )
  }
  if (chars(signature) > findingLimits.signatureChars) {
    throw new FindingError(
      `The signature has ${chars(signature)} characters. The limit is ${findingLimits.signatureChars}. Keep what stays the same when the fact comes back, and remove numbers and paths that change.`,
    )
  }
  return { kind, repository, signature }
}

/**
 * Checks a report and returns its stored form. Throws FindingError with what
 * to change.
 */
export function checkFindingReport(
  report: FindingReport,
): CheckedFindingReport {
  const key = checkKey(report)
  const title = report.title.trim()
  if (title === "" || lineBreak.test(title)) {
    throw new FindingError("The title must be one line of text.")
  }
  if (chars(title) > findingLimits.titleChars) {
    throw new FindingError(
      `The title has ${chars(title)} characters. The limit is ${findingLimits.titleChars}.`,
    )
  }
  const pullRequest = report.pullRequest ?? null
  if (
    pullRequest !== null &&
    (!Number.isSafeInteger(pullRequest) || pullRequest < 1)
  ) {
    throw new FindingError(
      "The pull request must be a whole number of 1 or more.",
    )
  }
  const commit =
    report.commit === undefined || report.commit === null
      ? null
      : report.commit.toLowerCase()
  if (commit !== null && !commitPattern.test(commit)) {
    throw new FindingError(
      "The commit must be the full commit id: 40 hex characters.",
    )
  }
  const url =
    report.url === undefined || report.url === null
      ? null
      : checkUrl("url", report.url)
  const detail =
    report.detail === undefined || report.detail === null
      ? null
      : report.detail.trim() || null
  if (detail !== null && chars(detail) > findingLimits.detailChars) {
    throw new FindingError(
      `The detail has ${chars(detail)} characters. The limit is ${findingLimits.detailChars}. Write a short note for the next reader, not log output.`,
    )
  }
  return { ...key, title, pullRequest, commit, url, detail }
}

/** Checks a change of a finding. Throws FindingError with what to change. */
export function checkFindingUpdate(
  update: FindingUpdate,
): CheckedFindingUpdate {
  const checked: CheckedFindingUpdate = {}
  if (update.state !== undefined) {
    const state = findingStates.find((known) => known === update.state)
    if (state === undefined) {
      throw new FindingError(
        `The state ${JSON.stringify(update.state)} is not one of "open", "known" or "fixed".`,
      )
    }
    checked.state = state
  }
  if (update.note !== undefined) {
    const note = update.note === null ? null : update.note.trim() || null
    if (
      note !== null &&
      (lineBreak.test(note) || chars(note) > findingLimits.noteChars)
    ) {
      throw new FindingError(
        `The note must be one line of ${findingLimits.noteChars} characters at most.`,
      )
    }
    checked.note = note
  }
  if (update.link !== undefined) {
    checked.link = update.link === null ? null : checkUrl("link", update.link)
  }
  if (
    checked.state === undefined &&
    checked.note === undefined &&
    checked.link === undefined
  ) {
    throw new FindingError("Give a state, a note or a link to change.")
  }
  return checked
}
