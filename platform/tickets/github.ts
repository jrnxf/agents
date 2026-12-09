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

import type { GitHubGraphQL, GraphQLError } from "../github/app"
import type { PullRequestRead } from "./claim-moves"

/** The most issues of one read. A list holds no more than this. */
export const maxIssuesPerRead = 50
// The most pull requests or branches of one query. More take a second query.
const pullRequestsPerQuery = 50

// The size of a page of blockers. GitHub allows 100. The spec names 50
// (5.2 step 1), which keeps the node count of a read of 50 issues low.
const blockerPage = 50
const labelPage = 100
// The newest label events of an issue that a read looks through for the last
// add of the ready label (spec 5.2 step 1). An older add counts as none, so
// the ticket waits until the owner adds the label again.
export const labelEventPage = 20

/**
 * The shared ready label from before each agent had its own (spec 5.2). The
 * dispatcher still reads it during the switch, so a ticket that the owner
 * labeled before keeps working. Remove it when no open ticket carries it.
 */
export const legacyReadyLabel = "ready-for-agent"

export const ticketReadPermissions = {
  issues: "read",
  pull_requests: "read",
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
  labels: string[]
  /**
   * For each label of the newest label events, in lower case: the login of
   * the account that last added it. A deleted account is null. A label with
   * no add in those events has no entry.
   */
  labeledBy: ReadonlyMap<string, string | null>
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
  labels(first: ${labelPage}) { nodes { name } }
  labelEvents: timelineItems(last: ${labelEventPage}, itemTypes: [LABELED_EVENT]) {
    nodes { ... on LabeledEvent { label { name } actor { login } } }
  }
  subIssues(first: 1) { totalCount }
  blockedBy(first: ${blockerPage}) { ${blockerFields} }`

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
      (_, i) =>
        `p${i}: pullRequest(number: $p${i}) { number state merged headRefName }`,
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
  headRefName: string
} | null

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
  labels: { nodes: ({ name: string } | null)[] } | null
  labelEvents?: {
    nodes?: ({
      label?: { name?: string } | null
      actor?: { login?: string } | null
    } | null)[]
  } | null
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
function labeledBy(
  issue: NonNullable<RawIssue>,
): ReadonlyMap<string, string | null> {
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
      ticketReadPermissions,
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
      labels: (issue.labels?.nodes ?? []).flatMap((label) =>
        label ? [label.name] : [],
      ),
      labeledBy: labeledBy(issue),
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
                headRefName: pr.headRefName,
              }
            : null,
        )
      }
    }
    return read
  }

  return {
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
