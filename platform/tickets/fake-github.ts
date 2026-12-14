// GitHub as the ticket reader sees it, for tests: each fixture is the GraphQL
// answer for one issue or pull request, read by the real reader of ./github.
// A test can change a fixture between two reads, as an edit on GitHub does.

import { legacyReadyLabel } from "./github"

import type { GitHubClient, GitHubGraphQL } from "../github/app"
import type { MergeableState, RollupState } from "./pull-checks"

export type FakeBlocker = {
  number: number
  state: "OPEN" | "CLOSED"
  stateReason?: string
  repository?: string
  // The last closer: a pull request with its merge and branches, or a commit.
  closer?:
    | { __typename: "PullRequest"; merged: boolean; base: string }
    | { __typename: "Commit" }
}

export type FakeIssue = {
  state?: "OPEN" | "CLOSED"
  title?: string
  body?: string
  /** The default is the shared ready label alone. */
  labels?: string[]
  /** Who added the first label, the newest add last. The default is `owner`. */
  labeledBy?: string[]
  /** The count of sub-issues, when no fixture lists them. */
  subIssues?: number
  /**
   * The sub-issues, in the order of the spec. Each one takes its state from
   * its own fixture. It sets the count too.
   */
  subIssueNumbers?: number[]
  /** The number of the parent issue. */
  parent?: number
  blockedBy?: FakeBlocker[]
  // More blockers than the token can read.
  hidden?: number
  // Blockers that GitHub gives as null nodes, each with a FORBIDDEN error.
  forbidden?: number
}

/** A pull request of `acme/shop`. */
export type FakePullRequest = {
  state: "OPEN" | "CLOSED" | "MERGED"
  headRefName: string
  /** The rollup of the head commit. None: the commit has no check. */
  rollup?: RollupState
  /** MERGEABLE when not set. */
  mergeable?: MergeableState
}

/** A blocker that a merged pull request into the default branch closed. */
export const mergedCloser = {
  __typename: "PullRequest",
  merged: true,
  base: "main",
} as const

function rawIssue(
  number: number,
  fixture: FakeIssue,
  issues: Record<number, FakeIssue>,
  canReadContents = true,
) {
  const nodes = (fixture.blockedBy ?? []).map((blocker) => ({
    id: `I_${blocker.number}`,
    number: blocker.number,
    state: blocker.state,
    stateReason: blocker.stateReason ?? null,
    repository: { nameWithOwner: blocker.repository ?? "acme/shop" },
    timelineItems: {
      nodes: blocker.closer
        ? [
            {
              closer:
                blocker.closer.__typename === "PullRequest"
                  ? {
                      __typename: "PullRequest",
                      merged: blocker.closer.merged,
                      baseRefName: blocker.closer.base,
                      repository: {
                        defaultBranchRef: canReadContents
                          ? { name: "main" }
                          : null,
                      },
                    }
                  : { __typename: "Commit" },
            },
          ]
        : [],
    },
  }))
  const forbidden = Array.from({ length: fixture.forbidden ?? 0 }, () => null)
  const labels = fixture.labels ?? [legacyReadyLabel]
  return {
    id: `I_${number}`,
    number,
    state: fixture.state ?? "OPEN",
    stateReason: null,
    title: fixture.title ?? `Ticket ${number}`,
    body: fixture.body ?? "Do the thing.",
    labels: { nodes: labels.map((name) => ({ name })) },
    labelEvents: {
      nodes: (fixture.labeledBy ?? ["owner"]).map((login) => ({
        label: { name: labels[0] ?? legacyReadyLabel },
        actor: { login },
      })),
    },
    parent: fixture.parent === undefined ? null : { number: fixture.parent },
    subIssues: {
      totalCount: fixture.subIssueNumbers?.length ?? fixture.subIssues ?? 0,
      nodes: (fixture.subIssueNumbers ?? []).map((child) => ({
        number: child,
        state: issues[child]?.state ?? "OPEN",
      })),
    },
    blockedBy: {
      totalCount: nodes.length + forbidden.length + (fixture.hidden ?? 0),
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [...nodes, ...forbidden],
    },
  }
}

// Each alias `iN` reads the issue of `$nN`, and `pN` the pull request of
// `$pN`. A number with no fixture gets null and a NOT_FOUND error, as GitHub
// answers for a missing issue or pull request. Each `bN` lists the open pull
// requests from the branch `$bN`. Each `lN` lists the open issues with the
// label `$lN`, and each `sN` reads the issue of `$sN`.
export function fakeGraphQL(
  issues: Record<number, FakeIssue>,
  pullRequests: Record<number, FakePullRequest> = {},
): GitHubGraphQL {
  return {
    async query(_repository, permissions, _query, variables) {
      const repository: Record<string, unknown> = {}
      const errors = []
      // As GitHub does, a token with no Contents (read) gets no default
      // branch of a closing pull request, and one FORBIDDEN error for it.
      const canReadContents = "contents" in permissions
      for (const [key, value] of Object.entries(variables)) {
        const pull = /^p(\d+)$/.exec(key)
        if (pull) {
          const alias = `p${pull[1]}`
          const fixture = pullRequests[value as number]
          repository[alias] = fixture
            ? {
                number: value,
                state: fixture.state,
                merged: fixture.state === "MERGED",
                headRefName: fixture.headRefName,
                mergeable: fixture.mergeable ?? "MERGEABLE",
                commits: {
                  nodes: [
                    {
                      commit: {
                        statusCheckRollup: fixture.rollup
                          ? { state: fixture.rollup }
                          : null,
                      },
                    },
                  ],
                },
              }
            : null
          if (!fixture) {
            errors.push({
              type: "NOT_FOUND",
              path: ["repository", alias],
              message: "Could not resolve to a PullRequest.",
            })
          }
          continue
        }
        const branch = /^b(\d+)$/.exec(key)
        if (branch) {
          repository[`b${branch[1]}`] = {
            nodes: Object.entries(pullRequests)
              .filter(
                ([, pr]) => pr.state === "OPEN" && pr.headRefName === value,
              )
              .map(([number, pr]) => ({
                number: Number(number),
                url: `https://github.com/acme/shop/pull/${number}`,
                headRefName: pr.headRefName,
              })),
          }
          continue
        }
        const label = /^l(\d+)$/.exec(key)
        if (label) {
          const name = String(value).toLowerCase()
          repository[`l${label[1]}`] = {
            nodes: Object.entries(issues)
              .filter(
                ([, fixture]) =>
                  (fixture.state ?? "OPEN") === "OPEN" &&
                  (fixture.labels ?? [legacyReadyLabel]).some(
                    (one) => one.toLowerCase() === name,
                  ),
              )
              .map(([number, fixture]) =>
                rawIssue(Number(number), fixture, issues),
              ),
          }
          continue
        }
        const match = /^([ns])(\d+)$/.exec(key)
        if (!match) continue
        const alias = `${match[1] === "n" ? "i" : "s"}${match[2]}`
        const fixture = issues[value as number]
        repository[alias] = fixture
          ? rawIssue(value as number, fixture, issues, canReadContents)
          : null
        if (!canReadContents) {
          for (const [k, blocker] of (fixture?.blockedBy ?? []).entries()) {
            if (blocker.closer?.__typename !== "PullRequest") continue
            errors.push({
              type: "FORBIDDEN",
              path: [
                "repository",
                alias,
                "blockedBy",
                "nodes",
                k,
                "timelineItems",
                "nodes",
                0,
                "closer",
                "repository",
                "defaultBranchRef",
              ],
              message: "Resource not accessible by integration",
            })
          }
        }
        for (let k = 0; k < (fixture?.forbidden ?? 0); k++) {
          errors.push({
            type: "FORBIDDEN",
            path: ["repository", alias, "blockedBy", "nodes", k],
            message: "Resource not accessible by integration",
          })
        }
        if (!fixture) {
          errors.push({
            type: "NOT_FOUND",
            path: ["repository", alias],
            message: "Could not resolve to an issue.",
          })
        }
      }
      return { data: { repository }, errors }
    },
  }
}

/** A sub-issue of a fake spec. `pullRequest` is the merged pull request that closed it. */
export type FakeSubIssue = {
  number: number
  state?: "OPEN" | "CLOSED"
  stateReason?: string
  pullRequest?: number
}

export type FakeSpec = {
  state?: "OPEN" | "CLOSED"
  subIssues: FakeSubIssue[]
  /** The bodies of the comments on the spec, oldest first. */
  comments?: string[]
  /** The kind of account that closed the spec: a person, or the App. */
  closedBy?: "User" | "Bot"
}

/**
 * The GraphQL answer for the spec read of ./github, from fixtures by issue
 * number. A number with no fixture gets null and a NOT_FOUND error.
 */
export function fakeSpecGraphQL(
  specs: Record<number, FakeSpec>,
): GitHubGraphQL {
  return {
    async query(_repository, _permissions, _query, variables) {
      const fixture = specs[variables.n as number]
      if (!fixture) {
        return {
          data: { repository: { issue: null } },
          errors: [
            {
              type: "NOT_FOUND",
              path: ["repository", "issue"],
              message: "Could not resolve to an issue.",
            },
          ],
        }
      }
      const nodes = fixture.subIssues.map((sub) => ({
        number: sub.number,
        state: sub.state ?? "CLOSED",
        stateReason:
          (sub.state ?? "CLOSED") === "CLOSED"
            ? (sub.stateReason ?? "COMPLETED")
            : null,
        timelineItems: {
          nodes:
            sub.pullRequest === undefined
              ? []
              : [
                  {
                    closer: {
                      __typename: "PullRequest",
                      number: sub.pullRequest,
                      url: `https://github.com/acme/shop/pull/${sub.pullRequest}`,
                      title: `Pull request ${sub.pullRequest}`,
                      merged: true,
                    },
                  },
                ],
        },
      }))
      return {
        data: {
          repository: {
            issue: {
              state: fixture.state ?? "OPEN",
              comments: {
                nodes: (fixture.comments ?? []).map((body) => ({ body })),
              },
              subIssues: { totalCount: nodes.length, nodes },
            },
          },
        },
        errors: [],
      }
    },
  }
}

/**
 * The issue writes of the GitHub client, recorded. Each call answers with
 * `answer.status`, which a test can change: 403 is an App that lacks Issues:
 * write.
 */
export function fakeIssueWriter(
  initial = 200,
  /** The specs of a `fakeSpecGraphQL`: a write that GitHub takes changes them. */
  specs?: Record<number, FakeSpec>,
) {
  const answer = { status: initial }
  const calls: {
    repository: string
    number: number
    change: { comment: string } | { close: "completed" }
    status: number
  }[] = []
  const client: Pick<GitHubClient, "writeIssue"> = {
    async writeIssue(repository, number, change) {
      calls.push({ repository, number, change, status: answer.status })
      const spec = specs?.[number]
      if (specs !== undefined && spec !== undefined && answer.status < 300) {
        const closed =
          spec.state === "CLOSED"
            ? spec
            : { ...spec, state: "CLOSED" as const, closedBy: "Bot" as const }
        specs[number] =
          "comment" in change
            ? { ...spec, comments: [...(spec.comments ?? []), change.comment] }
            : closed
        // GitHub answers with the issue: a close names who closed it.
        if ("close" in change) {
          return Response.json(
            { state: "closed", closed_by: { type: closed.closedBy ?? "User" } },
            { status: answer.status },
          )
        }
      }
      return new Response(null, { status: answer.status })
    },
  }
  return { client, calls, answer }
}
