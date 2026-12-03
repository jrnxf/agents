// The GitHub read of the ticket loop (ticket loop spec 5.1 step 2, 5.2 step
// 1): one GraphQL query for a set of issues of one repository. Propose reads
// the issues of a new list with it. The dispatcher reads the approved issues
// of each tick with it.
//
// The token names the one repository and only read permissions (spec 3.2, the
// narrow token). Issues: read covers the issues and their links. Pull
// requests: read covers the pull request that closed a blocker (spec 5.4).

import type { GitHubGraphQL, GraphQLError } from "../github/app"

/** The most issues of one read. A list holds no more than this. */
export const maxIssuesPerRead = 50

// The size of a page of blockers. GitHub allows 100. The spec names 50
// (5.2 step 1), which keeps the node count of a read of 50 issues low.
const blockerPage = 50
const labelPage = 100
// The newest label events of an issue that a read looks through for the last
// add of the ready label (spec 5.2 step 1). An older add counts as none, so
// the ticket waits until the owner adds the label again.
export const labelEventPage = 20

/** The label that lets the dispatcher claim a ticket (spec 5.2). */
export const readyLabel = "ready-for-agent"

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
   * The login of the account that last added the ready label, or null when
   * the newest label events hold no add of it. A deleted account is null.
   */
  readyLabeledBy: string | null
  /** Every blocker, after all pages. */
  blockedBy: BlockerRead[]
  /**
   * GitHub counts more blockers than the token could read, for example a
   * blocker in a repository that the token does not name.
   */
  hiddenBlockers: number
  subIssues: number
}

/** The read behind propose and the dispatcher. Tests pass a fake. */
export type TicketReader = {
  /**
   * Reads the issues of one repository. An issue that does not exist, or a
   * number that is a pull request, is null. It throws when GitHub fails.
   */
  readIssues(
    repository: string,
    numbers: readonly number[]
  ): Promise<Map<number, IssueRead | null>>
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

function issuesQuery(count: number): string {
  const variables = Array.from({ length: count }, (_, i) => `$n${i}: Int!`)
  const fields = Array.from(
    { length: count },
    (_, i) => `i${i}: issue(number: $n${i}) { ${issueFields} }`
  )
  return `query Tickets($owner: String!, $name: String!, ${variables.join(", ")}) {
  repository(owner: $owner, name: $name) { ${fields.join("\n")} }
}`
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

// The newest event is the last node.
function readyLabeledBy(issue: NonNullable<RawIssue>): string | null {
  const events = issue.labelEvents?.nodes ?? []
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    // GitHub label names do not depend on case.
    if (event?.label?.name?.toLowerCase() === readyLabel) {
      return event.actor?.login ?? null
    }
  }
  return null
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
        ]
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
      }.`
    )
  }
}

export function createGitHubTicketReader(graphql: GitHubGraphQL): TicketReader {
  async function morePages(
    repository: string,
    nodeId: string,
    after: string
  ): Promise<RawConnection> {
    const { data, errors } = await graphql.query(
      repository,
      ticketReadPermissions,
      morePagesQuery,
      { id: nodeId, after }
    )
    checkErrors(errors, repository)
    const connection = (data as { node?: { blockedBy?: RawConnection } } | null)
      ?.node?.blockedBy
    if (!connection) {
      throw new Error(`GitHub gave no next page of blockers in ${repository}.`)
    }
    return connection
  }

  return {
    async readIssues(repository, numbers) {
      const unique = [...new Set(numbers)]
      if (unique.length === 0) return new Map()
      if (unique.length > maxIssuesPerRead) {
        throw new Error(
          `One read takes ${maxIssuesPerRead} issues at most, not ${unique.length}.`
        )
      }
      const [owner, name] = repository.split("/")
      const variables: Record<string, unknown> = { owner, name }
      for (const [index, number] of unique.entries()) {
        variables[`n${index}`] = number
      }
      const { data, errors } = await graphql.query(
        repository,
        ticketReadPermissions,
        issuesQuery(unique.length),
        variables
      )
      checkErrors(errors, repository)
      const found = (data as { repository?: Record<string, RawIssue> } | null)
        ?.repository
      if (!found) {
        throw new Error(`GitHub gave no repository ${repository}.`)
      }

      const read = new Map<number, IssueRead | null>()
      for (const [index, number] of unique.entries()) {
        const issue = found[`i${index}`]
        if (!issue) {
          read.set(number, null)
          continue
        }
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
        read.set(number, {
          number: issue.number,
          nodeId: issue.id,
          state: issue.state,
          stateReason: issue.stateReason,
          title: issue.title,
          body: issue.body,
          labels: (issue.labels?.nodes ?? []).flatMap((label) =>
            label ? [label.name] : []
          ),
          readyLabeledBy: readyLabeledBy(issue),
          blockedBy: blockers,
          hiddenBlockers: Math.max(0, total - blockers.length),
          subIssues: issue.subIssues?.totalCount ?? 0,
        })
      }
      return read
    },
  }
}
