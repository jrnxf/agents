// The findings tools (findings spec 5.7). An agent reports what it found in a
// run, and reads what other runs found. The platform binds each call to the
// run and its agent: the input of no tool names a run or an agent.

import { z } from "zod"

import {
  defineTool,
  repositoryPattern,
  ToolError,
  type ToolContext,
  type ToolFinding,
  type ToolFindingOutcome,
  type ToolFindingSighting,
} from "../define"
import { findingLimits } from "../findings/limits"

function findingsOf(context: ToolContext, name: string) {
  if (context.findings === undefined) {
    throw new ToolError(`${name} is not available in this run.`)
  }
  return context.findings
}

function findingOut(finding: ToolFinding) {
  return {
    id: finding.id,
    kind: finding.kind,
    repository: finding.repository,
    signature: finding.signature,
    title: finding.title,
    state: finding.state,
    count: finding.count,
    firstSeenAt: finding.firstSeenAt.toISOString(),
    lastSeenAt: finding.lastSeenAt.toISOString(),
    stateNote: finding.stateNote,
    link: finding.link,
  }
}

/** The result of spec 5.3, so the model can say "seen 4 times". */
function reportOut(reported: {
  finding: ToolFinding
  outcome: ToolFindingOutcome
}) {
  const { finding, outcome } = reported
  return {
    id: finding.id,
    outcome,
    state: finding.state,
    count: finding.count,
    firstSeenAt: finding.firstSeenAt.toISOString(),
    lastSeenAt: finding.lastSeenAt.toISOString(),
    title: finding.title,
    link: finding.link,
  }
}

function sightingOut(sighting: ToolFindingSighting) {
  return {
    runId: sighting.runId,
    agentId: sighting.agentId,
    seenAt: sighting.seenAt.toISOString(),
    outcome: sighting.outcome,
    pullRequest: sighting.pullRequest,
    commit: sighting.commit,
    url: sighting.url,
    detail: sighting.detail,
  }
}

const kind = z
  .string()
  .describe(
    `What sort of fact it is, in kebab-case of at most ${findingLimits.kindChars} characters, such as "flake", "ci-failure" or "dependency".`,
  )

const repository = z
  .string()
  .regex(repositoryPattern, 'Give the repository as "owner/name".')
  .describe(
    'The repository of the fact, as "owner/name". Leave it out for a fact of no repository.',
  )

const state = z.enum(["open", "known", "fixed"])

const REPORT = "findings.report"

const reportInput = z
  .object({
    kind,
    repository: repository.optional(),
    signature: z
      .string()
      .describe(
        `What stays the same when the fact comes back, at most ${findingLimits.signatureChars} characters on one line.`,
      ),
    title: z
      .string()
      .describe(
        `One line for the owner, at most ${findingLimits.titleChars} characters. Only the first report of a finding sets it.`,
      ),
    pullRequest: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("The pull request that this run saw the fact on."),
    commit: z
      .string()
      .optional()
      .describe(
        "The full commit id (40 hex characters) that this run saw the fact on.",
      ),
    url: z
      .string()
      .optional()
      .describe("One https URL of this sighting, such as the failed job."),
    detail: z
      .string()
      .optional()
      .describe(
        `A short note for the next reader. Do not paste log output. At most ${findingLimits.detailChars} characters.`,
      ),
  })
  .strict()

const report = defineTool({
  name: REPORT,
  description:
    "Report a fact that this run found and that can come back, such as a flaky test or a broken dependency. The platform keeps it across runs: a second report of the same fact raises its count and sends no new push. Make the signature what stays the same when the fact comes back: a test name, a package and its version, an error with its numbers and paths removed. Call `findings.list` first, and reuse the signature of a finding that is the same fact. The result says if the finding is new, a repeat, or back after a fix, and how many times it was seen.",
  effect: "write",
  input: reportInput,
  // A sighting of this run and this key means the call took effect.
  reconcile: async (context) => {
    const found = await findingsOf(context, REPORT).reported(context.input)
    return found === null ? null : reportOut(found)
  },
  handler: async (call, context) =>
    reportOut(await findingsOf(context, REPORT).report(call)),
})

const LIST = "findings.list"

const list = defineTool({
  name: LIST,
  description:
    "List the findings that runs of any agent reported, the newest sighting first, each with its 5 newest sightings. Call it before `findings.report` to reuse the signature of a finding that is the same fact.",
  effect: "read",
  input: z
    .object({
      kind: kind.optional(),
      repository: repository.optional(),
      state: state
        .optional()
        .describe("Only the findings in this state. Default: open and known."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe("At most this many findings. Default: 20, at most 50."),
    })
    .strict(),
  handler: async (call, context) => {
    const listed = await findingsOf(context, LIST).list({
      states: call.state === undefined ? ["open", "known"] : [call.state],
      limit: call.limit ?? 20,
      ...(call.kind === undefined ? {} : { kind: call.kind }),
      ...(call.repository === undefined ? {} : { repository: call.repository }),
    })
    return {
      findings: listed.map(({ finding, sightings }) => ({
        ...findingOut(finding),
        sightings: sightings.map(sightingOut),
      })),
    }
  },
})

const UPDATE = "findings.update"

const update = defineTool({
  name: UPDATE,
  description:
    'Change the state, the note or the link of a finding. "known": a ticket or a pull request works on it, and a repeat stays quiet. "fixed": it is gone, and a later report reopens it. "open": nobody works on it yet.',
  effect: "write",
  input: z
    .object({
      id: z.string().describe("The id of the finding, from findings.list."),
      state: state.optional(),
      note: z
        .string()
        .optional()
        .describe(
          `Why the state changed, such as "Ticket #301". One line of at most ${findingLimits.noteChars} characters.`,
        ),
      link: z
        .string()
        .optional()
        .describe(
          "One https URL of the ticket or the pull request that works on it.",
        ),
    })
    .strict(),
  handler: async (call, context) => {
    const { id, ...change } = call
    return findingOut(await findingsOf(context, UPDATE).update(id, change))
  },
})

export const findings = { report, list, update }
