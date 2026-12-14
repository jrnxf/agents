// The GitHub read of the ticket loop (ticket loop spec 5.1 step 2, 5.2 step
// 1): one GraphQL query for a set of issues of one repository. Propose reads
// the issues of a new list with it. The dispatcher reads the approved issues
// of each tick with it, and the pull requests of the claims at `pr_open` in
// the same query (criterion 77). A retry asks for an open pull request from a
// branch of its ticket (spec 5.3).
//
// The token names the one repository and only read permissions (spec 3.2, the
// narrow token). Issues: read covers the issues and their links. Pull
// requests: read covers the pull request that closed a blocker (spec 5.4).

import {
  pullChecks,
  type MergeableState,
  type RollupState,
} from "./pull-checks"

import type { GitHubClient, GitHubGraphQL, GraphQLError } from "../github/app"
import type { PullRequestRead } from "./claim-moves"

/** The most issues of one read. A list holds no more than this. */
export const maxIssuesPerRead = 50
// The most pull requests or branches of one query. More take a second query.
const pullRequestsPerQuery = 50

// The size of a page of blockers. GitHub allows 100. The spec names 50
// (5.2 step 1), which keeps the node count of a read of 50 issues low.
const blockerPage = 50
const labelPage = 100
// The newest label events of a spec that a read looks through for the last
// add of the ready label (spec 5.1.1). An older add counts as none, so the
// spec waits until the owner adds the label again.
export const labelEventPage = 20

/**
 * The shared ready label from before each agent had its own (spec 5.2.1).
 * The service still reads it on a spec during the switch, so a spec that the
 * owner labeled before keeps working. Remove it when no open spec carries it.
 */
export const legacyReadyLabel = "ready-for-agent"

// Contents (read) lets the read see the default branch of the pull request
// that closed a blocker. Without it GitHub answers FORBIDDEN on
// `defaultBranchRef`, so a blocker that a merge closed reads as not done.
export const ticketReadPermissions = {
  contents: "read",
  issues: "read",
  pull_requests: "read",
} as const

// The read of a tick that names pull requests also reads the checks of their
// head commits (`statusCheckRollup`). The rollup holds the check runs of the
// commit, and a token reads check runs with Checks (read).
export const tickPullReadPermissions = {
  ...ticketReadPermissions,
  checks: "read",
} as const

/** How the last close of a blocker happened. */
export type Closer =
  | {
      kind: "pull_request"
      merged: boolean
      /** The pull request targets the default branch of its repository. */
      toDefaultBranch: boolean
    }
  /** A commit, a project, or a close by hand. */
  | { kind: "other" }
  /** GitHub gave no closer, or the token cannot read it. */
  | { kind: "unknown" }

export type BlockerRead = {
  nodeId: string
  /** `owner/name`, as GitHub spells it. */
  repository: string
  number: number
  state: "OPEN" | "CLOSED"
  /** `COMPLETED`, `NOT_PLANNED`, `DUPLICATE`, `REOPENED`, or null. */
  stateReason: string | null
  /** The closer of its last `ClosedEvent`. Null for an open blocker. */
  closer: Closer | null
}

export type IssueRead = {
  number: number
  nodeId: string
  state: "OPEN" | "CLOSED"
  stateReason: string | null
  title: string
  body: string
  /** Every blocker, after all pages. */
  blockedBy: BlockerRead[]
  /**
   * GitHub counts more blockers than the token could read, for example a
   * blocker in a repository that the token does not name.
   */
  hiddenBlockers: number
  subIssues: number
}

/** A tick's read of one repository. */
export type TickRead = {
  issues: Map<number, IssueRead | null>
  /** A number that is not a pull request of the repository is null. */
  pullRequests: Map<number, PullRequestRead | null>
}

/** An open pull request from a branch of a ticket. */
export type OpenTicketPullRequest = {
  number: number
  url: string
  headRefName: string
}

/** An open sub-issue of a spec, in the order of its spec on GitHub. */
export type SubIssueRead = { number: number; state: "OPEN" | "CLOSED" }

/**
 * The shape of an issue (spec 5.2.1): its labels, its parent, and its
 * sub-issues. The service reads it to find a spec and to check a lone issue.
 */
export type ShapeRead = {
  number: number
  state: "OPEN" | "CLOSED"
  labels: string[]
  /**
   * For each label of the newest label events, in lower case: the login of
   * the account that last added it. A deleted account is null. A label with
   * no add in those events has no entry.
   */
  labeledBy: ReadonlyMap<string, string | null>
  /** The number of the parent issue, or null for an issue with no parent. */
  parent: number | null
  /** The first sub-issues, in the order of the spec on GitHub. */
  subIssues: SubIssueRead[]
  /** All sub-issues, as GitHub counts them. More than `subIssues` holds. */
  subIssueCount: number
}

/** The shapes of one read of a repository. */
export type ShapesRead = {
  /** The open issues that carry one of the labels, each one once. */
  labeled: ShapeRead[]
  /** The issues asked for by number. A missing issue is null. */
  issues: Map<number, ShapeRead | null>
}

/** The read behind propose, the dispatcher and a retry. Tests pass a fake. */
export type TicketReader = {
  /**
   * Reads the issues of one repository. An issue that does not exist, or a
   * number that is a pull request, is null. It throws when GitHub fails.
   */
  readIssues(
    repository: string,
    numbers: readonly number[],
  ): Promise<Map<number, IssueRead | null>>
  /**
   * Reads issues and pull requests of one repository, in one query for up to
   * 50 pull requests. It throws when GitHub fails.
   */
  readTick(
    repository: string,
    issues: readonly number[],
    pullRequests: readonly number[],
  ): Promise<TickRead>
  /**
   * The open pull requests into the repository whose head is one of these
   * branches. It throws when GitHub fails.
   */
  openPullRequests(
    repository: string,
    branches: readonly string[],
  ): Promise<OpenTicketPullRequest[]>
  /**
   * Reads, in one query, the open issues of one repository that carry one of
   * the labels, and the issues of the numbers. It throws when GitHub fails.
   */
  readShapes(
    repository: string,
    labels: readonly string[],
    numbers: readonly number[],
  ): Promise<ShapesRead>
}

/**
 * A blocker is done when it closed as completed by a merged pull request into
 * the default branch (spec 5.4). A close by hand, by a commit, or as not
 * planned or duplicate is not done.
 */
export function closedByMerge(blocker: BlockerRead): boolean {
  return (
    blocker.state === "CLOSED" &&
    blocker.stateReason === "COMPLETED" &&
    blocker.closer?.kind === "pull_request" &&
    blocker.closer.merged &&
    blocker.closer.toDefaultBranch
  )
}

const blockerFields = `
  totalCount
  pageInfo { hasNextPage endCursor }
  nodes {
    id number state stateReason
    repository { nameWithOwner }
    timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) {
      nodes {
        ... on ClosedEvent {
          closer {
            __typename
            ... on PullRequest {
              merged baseRefName
              repository { defaultBranchRef { name } }
            }
          }
        }
      }
    }
  }`

const issueFields = `
  id number state stateReason title body
  subIssues(first: 1) { totalCount }
  blockedBy(first: ${blockerPage}) { ${blockerFields} }`

// The most sub-issues of one shape read. A list takes no more tickets.
export const subIssuePage = maxIssuesPerRead
// The most open issues of one label in one read. GitHub allows 100.
const labeledPage = 100

const shapeFields = `
  number state
  labels(first: ${labelPage}) { nodes { name } }
  labelEvents: timelineItems(last: ${labelEventPage}, itemTypes: [LABELED_EVENT]) {
    nodes { ... on LabeledEvent { label { name } actor { login } } }
  }
  parent { number }
  subIssues(first: ${subIssuePage}) { totalCount nodes { number state } }`

// Each alias `lN` lists the open issues with the label `$lN`, and each `sN`
// reads the issue of `$sN`. One alias for each label, as no data says
// whether the `labels` filter of GitHub takes any label or each label.
function shapesQuery(labels: number, numbers: number): string {
  const variables = [
    ...Array.from({ length: labels }, (_, i) => `$l${i}: String!`),
    ...Array.from({ length: numbers }, (_, i) => `$s${i}: Int!`),
  ]
  const fields = [
    ...Array.from(
      { length: labels },
      (_, i) =>
        `l${i}: issues(states: OPEN, labels: [$l${i}], first: ${labeledPage}) { nodes { ${shapeFields} } }`,
    ),
    ...Array.from(
      { length: numbers },
      (_, i) => `s${i}: issue(number: $s${i}) { ${shapeFields} }`,
    ),
  ]
  return `query TicketShapes($owner: String!, $name: String!, ${variables.join(", ")}) {
  repository(owner: $owner, name: $name) { ${fields.join("\n")} }
}`
}

type RawLabelEvents = {
  nodes?: ({
    label?: { name?: string } | null
    actor?: { login?: string } | null
  } | null)[]
} | null

type RawShape = {
  number: number
  state: "OPEN" | "CLOSED"
  labels: { nodes: ({ name: string } | null)[] } | null
  labelEvents?: RawLabelEvents
  parent?: { number: number } | null
  subIssues?: {
    totalCount: number
    nodes?: ({ number: number; state: "OPEN" | "CLOSED" } | null)[]
  } | null
} | null

function toShape(raw: NonNullable<RawShape>): ShapeRead {
  return {
    number: raw.number,
    state: raw.state,
    labels: (raw.labels?.nodes ?? []).flatMap((label) =>
      label ? [label.name] : [],
    ),
    labeledBy: labeledBy(raw),
    parent: raw.parent?.number ?? null,
    subIssues: (raw.subIssues?.nodes ?? []).flatMap((node) =>
      node ? [{ number: node.number, state: node.state }] : [],
    ),
    subIssueCount: raw.subIssues?.totalCount ?? 0,
  }
}

// The fields of a pull request of a tick: its state, when it merged or
// closed, its branch, the rollup of the checks of its head commit, and
// whether GitHub can merge it.
const pullRequestFields =
  "number state merged mergedAt closedAt headRefName mergeable commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }"

// Each alias `iN` reads the issue of `$nN`, and each `pN` the pull request of
// `$pN`.
function tickQuery(issues: number, pullRequests: number): string {
  const variables = [
    ...Array.from({ length: issues }, (_, i) => `$n${i}: Int!`),
    ...Array.from({ length: pullRequests }, (_, i) => `$p${i}: Int!`),
  ]
  const fields = [
    ...Array.from(
      { length: issues },
      (_, i) => `i${i}: issue(number: $n${i}) { ${issueFields} }`,
    ),
    ...Array.from(
      { length: pullRequests },
      (_, i) => `p${i}: pullRequest(number: $p${i}) { ${pullRequestFields} }`,
    ),
  ]
  return `query Tickets($owner: String!, $name: String!, ${variables.join(", ")}) {
  repository(owner: $owner, name: $name) { ${fields.join("\n")} }
}`
}

// Each alias `bN` asks for an open pull request from the branch `$bN`. One
// is enough to refuse a retry.
function branchesQuery(count: number): string {
  const variables = Array.from({ length: count }, (_, i) => `$b${i}: String!`)
  const fields = Array.from(
    { length: count },
    (_, i) =>
      `b${i}: pullRequests(states: OPEN, headRefName: $b${i}, first: 1) { nodes { number url headRefName } }`,
  )
  return `query TicketBranches($owner: String!, $name: String!, ${variables.join(", ")}) {
  repository(owner: $owner, name: $name) { ${fields.join("\n")} }
}`
}

type RawPullRequest = {
  number: number
  state: "OPEN" | "CLOSED" | "MERGED"
  merged: boolean
  mergedAt: string | null
  closedAt: string | null
  headRefName: string
  mergeable?: MergeableState
  commits?: {
    nodes?: ({
      commit?: { statusCheckRollup?: { state: RollupState } | null } | null
    } | null)[]
  }
} | null

/** A GitHub time, or null for none. */
function timeOf(value: string | null | undefined): Date | null {
  return value === null || value === undefined ? null : new Date(value)
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let start = 0; start < items.length; start += size) {
    out.push(items.slice(start, start + size))
  }
  return out
}

const morePagesQuery = `query TicketBlockers($id: ID!, $after: String!) {
  node(id: $id) {
    ... on Issue { blockedBy(first: ${blockerPage}, after: $after) { ${blockerFields} } }
  }
}`

type RawCloser = {
  __typename?: string
  merged?: boolean
  baseRefName?: string
  repository?: { defaultBranchRef?: { name?: string } | null } | null
} | null

type RawBlocker = {
  id: string
  number: number
  state: "OPEN" | "CLOSED"
  stateReason: string | null
  repository: { nameWithOwner: string }
  timelineItems?: { nodes?: ({ closer?: RawCloser } | null)[] } | null
} | null

type RawConnection = {
  totalCount: number
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
  nodes: RawBlocker[]
}

type RawIssue = {
  id: string
  number: number
  state: "OPEN" | "CLOSED"
  stateReason: string | null
  title: string
  body: string
  subIssues: { totalCount: number } | null
  blockedBy: RawConnection | null
} | null

function toCloser(blocker: NonNullable<RawBlocker>): Closer | null {
  if (blocker.state !== "CLOSED") return null
  const closer = blocker.timelineItems?.nodes?.at(-1)?.closer
  if (!closer?.__typename) return { kind: "unknown" }
  if (closer.__typename !== "PullRequest") return { kind: "other" }
  const defaultBranch = closer.repository?.defaultBranchRef?.name
  return {
    kind: "pull_request",
    merged: closer.merged === true,
    toDefaultBranch:
      defaultBranch !== undefined && closer.baseRefName === defaultBranch,
  }
}

// The newest event is the last node, so a later add wins.
function labeledBy(issue: {
  labelEvents?: RawLabelEvents
}): ReadonlyMap<string, string | null> {
  const adds = new Map<string, string | null>()
  for (const event of issue.labelEvents?.nodes ?? []) {
    const name = event?.label?.name
    // GitHub label names do not depend on case.
    if (name) adds.set(name.toLowerCase(), event?.actor?.login ?? null)
  }
  return adds
}

function toBlockers(nodes: RawBlocker[]): BlockerRead[] {
  return nodes.flatMap((node) =>
    node === null
      ? []
      : [
          {
            nodeId: node.id,
            repository: node.repository.nameWithOwner,
            number: node.number,
            state: node.state,
            stateReason: node.stateReason,
            closer: toCloser(node),
          },
        ],
  )
}

// An error on a closer leaves the closer null, which reads as unknown and so
// as not done. A blocker that the token cannot read, such as one in a
// repository that the token does not name, is a null node: it counts as a
// hidden blocker. A missing issue is null. Every other error fails the read,
// so a partial answer never looks like a full one.
function checkErrors(errors: GraphQLError[], repository: string): void {
  for (const error of errors) {
    const path = error.path ?? []
    if (path.includes("closer")) continue
    if (
      (error.type === "FORBIDDEN" || error.type === "NOT_FOUND") &&
      path.includes("blockedBy")
    ) {
      continue
    }
    if (
      error.type === "NOT_FOUND" &&
      path.length === 2 &&
      path[0] === "repository"
    ) {
      continue
    }
    throw new Error(
      `GitHub failed the issue read of ${repository}: ${error.type ?? "error"}${
        path.length > 0 ? ` at ${path.join(".")}` : ""
      }.`,
    )
  }
}

export function createGitHubTicketReader(graphql: GitHubGraphQL): TicketReader {
  async function morePages(
    repository: string,
    nodeId: string,
    after: string,
  ): Promise<RawConnection> {
    const { data, errors } = await graphql.query(
      repository,
      ticketReadPermissions,
      morePagesQuery,
      { id: nodeId, after },
    )
    checkErrors(errors, repository)
    const connection = (data as { node?: { blockedBy?: RawConnection } } | null)
      ?.node?.blockedBy
    if (!connection) {
      throw new Error(`GitHub gave no next page of blockers in ${repository}.`)
    }
    return connection
  }

  // One query: the issues, and up to 50 pull requests.
  async function query(
    repository: string,
    issues: readonly number[],
    pullRequests: readonly number[],
  ): Promise<Record<string, RawIssue | RawPullRequest>> {
    const [owner, name] = repository.split("/")
    const variables: Record<string, unknown> = { owner, name }
    for (const [index, number] of issues.entries()) {
      variables[`n${index}`] = number
    }
    for (const [index, number] of pullRequests.entries()) {
      variables[`p${index}`] = number
    }
    const { data, errors } = await graphql.query(
      repository,
      pullRequests.length > 0 ? tickPullReadPermissions : ticketReadPermissions,
      tickQuery(issues.length, pullRequests.length),
      variables,
    )
    checkErrors(errors, repository)
    const found = (
      data as {
        repository?: Record<string, RawIssue | RawPullRequest>
      } | null
    )?.repository
    if (!found) {
      throw new Error(`GitHub gave no repository ${repository}.`)
    }
    return found
  }

  async function toIssue(
    repository: string,
    issue: NonNullable<RawIssue>,
  ): Promise<IssueRead> {
    let connection = issue.blockedBy
    const blockers: BlockerRead[] = []
    let total = connection?.totalCount ?? 0
    while (connection) {
      blockers.push(...toBlockers(connection.nodes))
      total = connection.totalCount
      const { hasNextPage, endCursor } = connection.pageInfo
      connection =
        hasNextPage && endCursor !== null
          ? await morePages(repository, issue.id, endCursor)
          : null
    }
    return {
      number: issue.number,
      nodeId: issue.id,
      state: issue.state,
      stateReason: issue.stateReason,
      title: issue.title,
      body: issue.body,
      blockedBy: blockers,
      hiddenBlockers: Math.max(0, total - blockers.length),
      subIssues: issue.subIssues?.totalCount ?? 0,
    }
  }

  async function readTick(
    repository: string,
    issueNumbers: readonly number[],
    pullRequestNumbers: readonly number[],
  ): Promise<TickRead> {
    const issues = [...new Set(issueNumbers)]
    const pulls = chunks([...new Set(pullRequestNumbers)], pullRequestsPerQuery)
    const read: TickRead = { issues: new Map(), pullRequests: new Map() }
    if (issues.length === 0 && pulls.length === 0) return read
    if (issues.length > maxIssuesPerRead) {
      throw new Error(
        `One read takes ${maxIssuesPerRead} issues at most, not ${issues.length}.`,
      )
    }
    // The issues go with the first page of pull requests.
    for (const [page, numbers] of (pulls.length > 0 ? pulls : [[]]).entries()) {
      const asked = page === 0 ? issues : []
      const found = await query(repository, asked, numbers)
      for (const [index, number] of asked.entries()) {
        const issue = found[`i${index}`] as RawIssue | undefined
        read.issues.set(number, issue ? await toIssue(repository, issue) : null)
      }
      for (const [index, number] of numbers.entries()) {
        const pr = found[`p${index}`] as RawPullRequest | undefined
        read.pullRequests.set(
          number,
          pr
            ? {
                number: pr.number,
                state: pr.state,
                merged: pr.merged,
                mergedAt: timeOf(pr.mergedAt),
                closedAt: timeOf(pr.closedAt),
                headRefName: pr.headRefName,
                checks: pullChecks(
                  pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ??
                    null,
                  pr.mergeable ?? "UNKNOWN",
                ),
              }
            : null,
        )
      }
    }
    return read
  }

  async function readShapes(
    repository: string,
    labels: readonly string[],
    numbers: readonly number[],
  ): Promise<ShapesRead> {
    const named = [...new Set(labels)]
    const asked = [...new Set(numbers)]
    const read: ShapesRead = { labeled: [], issues: new Map() }
    if (named.length === 0 && asked.length === 0) return read
    if (asked.length > maxIssuesPerRead) {
      throw new Error(
        `One read takes ${maxIssuesPerRead} issues at most, not ${asked.length}.`,
      )
    }
    const [owner, name] = repository.split("/")
    const variables: Record<string, unknown> = { owner, name }
    for (const [index, label] of named.entries()) variables[`l${index}`] = label
    for (const [index, number] of asked.entries())
      variables[`s${index}`] = number
    const { data, errors } = await graphql.query(
      repository,
      ticketReadPermissions,
      shapesQuery(named.length, asked.length),
      variables,
    )
    checkErrors(errors, repository)
    const found = (
      data as {
        repository?: Record<
          string,
          RawShape | { nodes?: RawShape[] } | null | undefined
        >
      } | null
    )?.repository
    if (!found) throw new Error(`GitHub gave no repository ${repository}.`)
    const seen = new Set<number>()
    for (const index of named.keys()) {
      const list = found[`l${index}`] as { nodes?: RawShape[] } | null
      for (const node of list?.nodes ?? []) {
        if (node === null || seen.has(node.number)) continue
        seen.add(node.number)
        read.labeled.push(toShape(node))
      }
    }
    for (const [index, number] of asked.entries()) {
      const node = found[`s${index}`] as RawShape | undefined
      read.issues.set(number, node ? toShape(node) : null)
    }
    return read
  }

  return {
    readShapes,
    async readIssues(repository, numbers) {
      return (await readTick(repository, numbers, [])).issues
    },
    readTick,
    async openPullRequests(repository, branches) {
      const [owner, name] = repository.split("/")
      const open: OpenTicketPullRequest[] = []
      for (const page of chunks([...new Set(branches)], pullRequestsPerQuery)) {
        const variables: Record<string, unknown> = { owner, name }
        for (const [index, branch] of page.entries()) {
          variables[`b${index}`] = branch
        }
        const { data, errors } = await graphql.query(
          repository,
          ticketReadPermissions,
          branchesQuery(page.length),
          variables,
        )
        checkErrors(errors, repository)
        const found = (
          data as {
            repository?: Record<
              string,
              { nodes?: (OpenTicketPullRequest | null)[] } | null
            >
          } | null
        )?.repository
        if (!found) {
          throw new Error(`GitHub gave no repository ${repository}.`)
        }
        for (const index of page.keys()) {
          for (const pr of found[`b${index}`]?.nodes ?? []) {
            if (pr) open.push(pr)
          }
        }
      }
      return open
    },
  }
}

// ---------------------------------------------------------------------------
// The spec issue (ticket loop spec 9): the read of its sub-issues, and the two
// writes at the end of its list.

/** The most sub-issues that the read of a spec looks at. */
export const specSubIssuePage = 100

/** A sub-issue of a spec, and the merged pull request that closed it. */
export type SpecSubIssue = {
  number: number
  state: "OPEN" | "CLOSED"
  /** `COMPLETED`, `NOT_PLANNED`, `DUPLICATE`, `REOPENED`, or null. */
  stateReason: string | null
  /** Set when a merged pull request closed the sub-issue. */
  pullRequest: { number: number; url: string; title: string } | null
}

/**
 * The fixed line at the end of the comment of the service on a spec, with
 * the id of its list. A read finds it, so a comment whose write failed but
 * reached GitHub is not posted twice. A later list of the spec posts its own.
 */
export function specCommentMarker(listId: string): string {
  return `<!-- agents:spec-close:${listId} -->`
}

const markerPattern = /<!-- agents:spec-close:([\w-]+) -->/g

/** The last comments of a spec that the read looks at for the marker. */
export const specCommentPage = 50

export type SpecRead = {
  state: "OPEN" | "CLOSED"
  /** The lists whose comment (with `specCommentMarker`) is on the spec. */
  commentedLists: string[]
  subIssues: SpecSubIssue[]
  /** The spec has more sub-issues than the read looked at. */
  truncated: boolean
}

/** The answer to a close. \`byOther\`: the spec was closed by a person first. */
export type SpecClosed = { byOther: boolean }

/** The refusal of GitHub to a write: the App lacks the permission. */
export class SpecWriteDenied extends Error {
  readonly status: number

  constructor(status: number) {
    super(`GitHub answered ${status} to the write on the spec issue.`)
    this.name = "SpecWriteDenied"
    this.status = status
  }
}

/**
 * Another answer of GitHub to a write than a success or a 403. The message
 * holds the details for the log. The status is the stable part.
 */
export class SpecWriteFailed extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = "SpecWriteFailed"
    this.status = status
  }
}

export type SpecGitHub = {
  /** Null when the issue does not exist. Throws when GitHub fails. */
  readSpec(repository: string, number: number): Promise<SpecRead | null>
  /** Adds one comment. Throws `SpecWriteDenied` on a 403. */
  comment(repository: string, number: number, body: string): Promise<void>
  /**
   * Closes the issue with the reason completed. Same throws. GitHub answers
   * 200 to a close of a closed issue, so the answer says who closed it.
   */
  close(repository: string, number: number): Promise<SpecClosed>
}

const specQuery = `query Spec($owner: String!, $name: String!, $n: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $n) {
      state
      comments(last: ${specCommentPage}) { nodes { body } }
      subIssues(first: ${specSubIssuePage}) {
        totalCount
        nodes {
          number state stateReason
          timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) {
            nodes {
              ... on ClosedEvent {
                closer {
                  __typename
                  ... on PullRequest { number url title merged }
                }
              }
            }
          }
        }
      }
    }
  }
}`

type RawSpec = {
  state: "OPEN" | "CLOSED"
  comments?: { nodes?: ({ body?: string } | null)[] } | null
  subIssues: {
    totalCount: number
    nodes: ({
      number: number
      state: "OPEN" | "CLOSED"
      stateReason: string | null
      timelineItems?: {
        nodes?: ({
          closer?: {
            __typename?: string
            number?: number
            url?: string
            title?: string
            merged?: boolean
          } | null
        } | null)[]
      } | null
    } | null)[]
  } | null
} | null

/**
 * The spec client: the read with the narrow read token, and the writes with
 * the token of the GitHub client.
 */
export function createGitHubSpecClient(
  graphql: GitHubGraphQL,
  client: Pick<GitHubClient, "writeIssue">,
): SpecGitHub {
  async function write(
    repository: string,
    number: number,
    change: Parameters<GitHubClient["writeIssue"]>[2],
  ): Promise<Response> {
    const response = await client.writeIssue(repository, number, change)
    if (!response.ok) await response.body?.cancel()
    if (response.status === 403) throw new SpecWriteDenied(403)
    if (!response.ok) {
      throw new SpecWriteFailed(
        response.status,
        `GitHub answered ${response.status} to the write on ${repository}#${number}.`,
      )
    }
    return response
  }

  return {
    async readSpec(repository, number) {
      const [owner, name] = repository.split("/")
      const { data, errors } = await graphql.query(
        repository,
        ticketReadPermissions,
        specQuery,
        { owner, name, n: number },
      )
      // A missing issue is null with a NOT_FOUND error. Any other error
      // fails the read, so a partial answer never closes a spec.
      for (const error of errors) {
        if (error.type === "NOT_FOUND" && error.path?.length === 2) continue
        throw new Error(
          `GitHub failed the spec read of ${repository}#${number}: ${error.type ?? "error"}.`,
        )
      }
      const found = (data as { repository?: { issue?: RawSpec } } | null)
        ?.repository
      if (!found) throw new Error(`GitHub gave no repository ${repository}.`)
      const issue = found.issue ?? null
      if (issue === null) return null
      const nodes = issue.subIssues?.nodes ?? []
      return {
        state: issue.state,
        commentedLists: (issue.comments?.nodes ?? []).flatMap((node) =>
          [...(node?.body ?? "").matchAll(markerPattern)].flatMap((match) =>
            match[1] === undefined ? [] : [match[1]],
          ),
        ),
        truncated: (issue.subIssues?.totalCount ?? 0) > nodes.length,
        subIssues: nodes.flatMap((node): SpecSubIssue[] => {
          if (node === null) return []
          const closer = node.timelineItems?.nodes?.at(-1)?.closer
          const pullRequest =
            closer?.__typename === "PullRequest" &&
            closer.merged === true &&
            typeof closer.number === "number" &&
            typeof closer.url === "string"
              ? {
                  number: closer.number,
                  url: closer.url,
                  title: closer.title ?? "",
                }
              : null
          return [
            {
              number: node.number,
              state: node.state,
              stateReason: node.stateReason,
              pullRequest,
            },
          ]
        }),
      }
    },
    async comment(repository, number, body) {
      const response = await write(repository, number, { comment: body })
      await response.body?.cancel()
    },
    async close(repository, number) {
      const response = await write(repository, number, { close: "completed" })
      // The issue as GitHub stores it. A close by the App has a bot as
      // \`closed_by\`. A person who closed the spec first stays its closer.
      const issue = (await response.json().catch(() => null)) as {
        closed_by?: { type?: string } | null
      } | null
      const type = issue?.closed_by?.type
      return { byOther: type !== undefined && type !== "Bot" }
    },
  }
}
