// The reads of the text around a repository: an issue with its comments, the
// comments of a pull request, the list of pull requests, and the diff of one
// pull request. `repo.issue`, `repo.pull_request_comments`, `repo.pull_requests`
// and `repo.pull_request_diff` call them with the repository of the run (M4
// 6.16). Every read is a GET through the client of the GitHub App, with a token
// that has one read permission. Each result holds `resultChars` characters at
// most, and a note says what the cut left out.

import { z } from "zod"

import { GitHubError } from "../../github/error"
import { fitDiff } from "./content"
import { cutToFit, resultChars, startOf, type GitHubReader } from "./shared"

import type { ReadPermission } from "../../github/app"

export const discussionLimits = {
  /** The characters of the body of an issue. */
  bodyChars: 10_000,
  /** The characters of one comment. */
  commentChars: 3_000,
  /** The comments of one list that a result reads, the newest ones. */
  commentsPerRead: 100,
  /** The pull requests of a list, when the input gives no limit. */
  defaultPullRequests: 20,
  /** The most pull requests of one list. */
  maxPullRequests: 50,
  /** The files of one page of the diff of a pull request. */
  filesPerPage: 100,
  /** The most pages of the files of a pull request that one read asks for. */
  maxFilePages: 30,
  /** The files that GitHub lists for one pull request. */
  githubFiles: 3_000,
} as const

const notSetUp =
  "The GitHub App is not set up. Set GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY."

const jsonSize = (value: unknown) => JSON.stringify(value).length

// One GET, as parsed JSON. The error says the status only. No text of an error
// answer goes on. `missing` says what a 404 can mean here, as a number can
// belong to an issue or to a pull request.
async function getPage<T>(
  client: GitHubReader | undefined,
  repo: string,
  path: string,
  permission: ReadPermission,
  what: string,
  schema: z.ZodType<T>,
  missing?: string,
): Promise<{ data: T; lastPage: number }> {
  if (!client) throw new Error(notSetUp)
  const response = await client.request(repo, path, { permission })
  if (!response.ok) {
    await response.body?.cancel()
    throw new GitHubError(
      response.status,
      response.status === 404 && missing !== undefined
        ? `GitHub found no ${what}. ${missing}`
        : response.status === 403
          ? `GitHub refused to read ${what} (HTTP 403). The App lacks the read permission, or a rate limit is reached.`
          : `GitHub answered HTTP ${response.status} to the read of ${what}.`,
    )
  }
  const answer = schema.safeParse(await response.json().catch(() => null))
  if (!answer.success) {
    throw new Error(`GitHub gave an answer that the tool cannot read: ${what}.`)
  }
  return { data: answer.data, lastPage: lastPageOf(response.headers) }
}

// The number of the last page, from the Link header of GitHub. One page when
// there is no such header.
function lastPageOf(headers: Headers): number {
  const last = /<([^>]*)>\s*;\s*rel="last"/.exec(headers.get("link") ?? "")
  const page = last?.[1] ? /[?&]page=(\d+)/.exec(last[1])?.[1] : undefined
  return page === undefined ? 1 : Math.max(1, Number(page))
}

async function getJson<T>(
  client: GitHubReader | undefined,
  repo: string,
  path: string,
  permission: ReadPermission,
  what: string,
  schema: z.ZodType<T>,
  missing?: string,
): Promise<T> {
  const page = await getPage(
    client,
    repo,
    path,
    permission,
    what,
    schema,
    missing,
  )
  return page.data
}

/**
 * The newest comments of a list, oldest first: `commentsPerRead` at most, and
 * how many the list holds. GitHub lists the oldest comment first, so the first
 * page says where the last page is. `path` has no query.
 */
async function newestComments<T>(
  client: GitHubReader | undefined,
  repo: string,
  path: string,
  permission: ReadPermission,
  what: string,
  schema: z.ZodType<T[]>,
  missing?: string,
): Promise<{ items: T[]; total: number }> {
  const perRead = discussionLimits.commentsPerRead
  const pageOf = (page: number) =>
    getPage(
      client,
      repo,
      `${path}?per_page=${perRead}&page=${page}`,
      permission,
      what,
      schema,
      missing,
    )
  const first = await pageOf(1)
  if (first.lastPage <= 1) {
    return { items: first.data, total: first.data.length }
  }
  const last = await pageOf(first.lastPage)
  let items = last.data
  // A short last page holds fewer than the newest comments that a read gives.
  if (items.length < perRead) {
    const before =
      first.lastPage === 2
        ? first.data
        : (await pageOf(first.lastPage - 1)).data
    items = [...before, ...items]
  }
  return {
    items: items.slice(-perRead),
    total: (first.lastPage - 1) * perRead + last.data.length,
  }
}

const person = z.object({ login: z.string() }).nullish()

const commentAnswer = z.object({
  user: person,
  // How the author relates to the repository: OWNER, MEMBER, CONTRIBUTOR, NONE.
  author_association: z.string().nullish(),
  body: z.string().nullish(),
  created_at: z.string().nullish(),
})

const issueAnswer = z.object({
  number: z.int(),
  title: z.string(),
  state: z.string(),
  state_reason: z.string().nullish(),
  user: person,
  body: z.string().nullish(),
  labels: z
    .array(z.union([z.string(), z.object({ name: z.string() })]))
    .nullish(),
  comments: z.int().nullish(),
  created_at: z.string().nullish(),
  // Only a pull request has this field.
  pull_request: z.unknown().optional(),
})

const reviewCommentAnswer = commentAnswer.extend({
  path: z.string().nullish(),
  line: z.int().nullish(),
  original_line: z.int().nullish(),
  in_reply_to_id: z.int().nullish(),
})

type Comment = {
  author: string | null
  authorAssociation: string | null
  createdAt: string | null
  body: string
  [more: string]: unknown
}

// A comment as the result gives it, with a body of `commentChars` at most.
function commentOf(
  answer: z.output<typeof commentAnswer>,
  more: Record<string, unknown> = {},
): Comment {
  const body = answer.body ?? ""
  const short = body.length > discussionLimits.commentChars
  return {
    author: answer.user?.login ?? null,
    authorAssociation: answer.author_association ?? null,
    createdAt: answer.created_at ?? null,
    ...more,
    body: short ? `${startOf(body, discussionLimits.commentChars - 1)}…` : body,
  }
}

/**
 * The newest comments that fit in `room` characters of JSON, oldest first,
 * and how many older ones the room left out.
 */
function newestThatFit(
  comments: Comment[],
  room: number,
): { kept: Comment[]; leftOut: number } {
  const kept: Comment[] = []
  let left = room
  for (const comment of comments.toReversed()) {
    left -= jsonSize(comment) + 1
    if (left < 0) break
    kept.unshift(comment)
  }
  return { kept, leftOut: comments.length - kept.length }
}

// The size of the JSON of a list of comments.
const sizeOf = (comments: Comment[]) =>
  comments.reduce((sum, comment) => sum + jsonSize(comment) + 1, 0)

const noteOf = (parts: (string | false | undefined)[]) => {
  const note = parts.filter(Boolean).join(" ")
  return note === "" ? undefined : note
}

// The short result for a number that belongs to a pull request.
const pullRequestNote = (number: number, title: string) =>
  JSON.stringify({
    number,
    isPullRequest: true,
    title,
    note: `Number ${number} is a pull request, not an issue. Read it with repo.pull_request, repo.pull_request_comments and repo.pull_request_diff.`,
  })

const pullTitleAnswer = z.object({ title: z.string() })

/**
 * One issue with its newest comments, oldest first. A number that belongs to a
 * pull request gives a short result that names the pull request tools.
 */
export async function readIssue(
  client: GitHubReader | undefined,
  repo: string,
  number: number,
): Promise<string> {
  const what = `issue ${number} of ${repo}`
  const found = await getJson(
    client,
    repo,
    `issues/${number}`,
    "issues",
    what,
    issueAnswer,
  ).catch(async (error: unknown) => {
    // The token of the Issues read may get a 404 for a pull request. Try the
    // pull request once, so the model learns what the number is.
    if (!(error instanceof GitHubError) || error.status !== 404) throw error
    const pull = await getJson(
      client,
      repo,
      `pulls/${number}`,
      "pull_requests",
      `pull request ${number} of ${repo}`,
      pullTitleAnswer,
    ).catch(() => undefined)
    if (!pull) throw error
    return pull
  })
  if (!("state" in found) || found.pull_request !== undefined) {
    return pullRequestNote(number, found.title)
  }
  const issue = found
  const { items: answered, total: counted } = await newestComments(
    client,
    repo,
    `issues/${number}/comments`,
    "issues",
    `the comments of ${what}`,
    z.array(commentAnswer),
  )
  const comments = answered.map((comment) => commentOf(comment))
  const total = Math.max(issue.comments ?? 0, counted)
  const commentsCut = answered.some(
    (comment) => (comment.body ?? "").length > discussionLimits.commentChars,
  )

  const make = (body: string) => {
    const head = {
      number: issue.number,
      title: issue.title,
      state: issue.state_reason
        ? `${issue.state} (${issue.state_reason})`
        : issue.state,
      author: issue.user?.login ?? null,
      createdAt: issue.created_at ?? null,
      labels: (issue.labels ?? []).map((label) =>
        typeof label === "string" ? label : label.name,
      ),
    }
    const fullBody = issue.body ?? ""
    const bodyCut = body !== fullBody
    // The room of the comments is what the head and the note leave.
    const room =
      resultChars - jsonSize({ ...head, body, note: "x".repeat(300) }) - 40
    const { kept, leftOut } = newestThatFit(comments, room)
    return {
      ...head,
      note: noteOf([
        bodyCut &&
          `The body is cut after ${body.length} of ${fullBody.length} characters.`,
        total > kept.length &&
          `The issue has ${total} comments. The ${total - kept.length} oldest are left out${leftOut > 0 ? `, so the result fits ${resultChars} characters` : ""}.`,
        commentsCut &&
          `A comment over ${discussionLimits.commentChars} characters is cut.`,
      ]),
      body,
      comments: kept,
    }
  }
  return JSON.stringify(
    cutToFit(startOf(issue.body ?? "", discussionLimits.bodyChars), {
      keep: startOf,
      make,
      size: jsonSize,
    }),
  )
}

// The note on a list that has older comments than the result shows.
const leftOf = (label: string, total: number, shown: { kept: Comment[] }) =>
  total > shown.kept.length &&
  `The ${label} list has ${total} comments. The ${total - shown.kept.length} oldest are left out.`

/**
 * The newest conversation comments and review comments of one pull request,
 * each list oldest first. A number that belongs to an issue gives a clear
 * error.
 */
export async function readPullRequestComments(
  client: GitHubReader | undefined,
  repo: string,
  number: number,
): Promise<string> {
  const what = `pull request ${number} of ${repo}`
  // The review comments first: GitHub answers 404 here to an issue number.
  const review = await newestComments(
    client,
    repo,
    `pulls/${number}/comments`,
    "pull_requests",
    `the review comments of ${what}`,
    z.array(reviewCommentAnswer),
    `Number ${number} may be an issue: read it with repo.issue.`,
  )
  const conversation = await newestComments(
    client,
    repo,
    `issues/${number}/comments`,
    "pull_requests",
    `the comments of ${what}`,
    z.array(commentAnswer),
  )
  const conversationComments = conversation.items.map((comment) =>
    commentOf(comment),
  )
  const reviewComments = review.items.map((comment) =>
    commentOf(comment, {
      path: comment.path ?? null,
      line: comment.line ?? comment.original_line ?? null,
      replyTo: comment.in_reply_to_id ?? null,
    }),
  )

  const shortened = [...conversation.items, ...review.items].some(
    (comment) => (comment.body ?? "").length > discussionLimits.commentChars,
  )
  // Half of the room for each list, and what the shorter list leaves goes to
  // the longer one.
  const half = Math.floor((resultChars - 1_200) / 2)
  const conversationRoom = Math.max(
    half,
    resultChars - 1_200 - sizeOf(reviewComments),
  )
  const reviewRoom = Math.max(
    half,
    resultChars - 1_200 - sizeOf(conversationComments),
  )
  const shownConversation = newestThatFit(
    conversationComments,
    conversationRoom,
  )
  const shownReview = newestThatFit(reviewComments, reviewRoom)
  const anyLeft =
    conversation.total > shownConversation.kept.length ||
    review.total > shownReview.kept.length
  return JSON.stringify({
    number,
    note: noteOf([
      leftOf("conversation", conversation.total, shownConversation),
      leftOf("review", review.total, shownReview),
      anyLeft &&
        `A read gives the newest ${discussionLimits.commentsPerRead} comments of a list, and the result fits ${resultChars} characters.`,
      shortened &&
        `A comment over ${discussionLimits.commentChars} characters is cut.`,
    ]),
    conversation: shownConversation.kept,
    review: shownReview.kept,
  })
}

const listedPullAnswer = z.object({
  number: z.int(),
  title: z.string(),
  state: z.string(),
  draft: z.boolean().nullish(),
  user: person,
  head: z.object({ ref: z.string() }),
  base: z.object({ ref: z.string() }),
  labels: z.array(z.object({ name: z.string() })).nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  merged_at: z.string().nullish(),
})

export type PullRequestState = "open" | "closed" | "all"

/**
 * The newest pull requests of the repository, with a state filter. The list
 * holds `limit` entries at most, and fewer when the result would pass
 * `resultChars`.
 */
export async function listPullRequests(
  client: GitHubReader | undefined,
  repo: string,
  state: PullRequestState,
  limit: number,
): Promise<string> {
  const count = Math.min(Math.max(1, limit), discussionLimits.maxPullRequests)
  const found = await getJson(
    client,
    repo,
    `pulls?state=${state}&sort=created&direction=desc&per_page=${count}`,
    "pull_requests",
    `the ${state} pull requests of ${repo}`,
    z.array(listedPullAnswer),
  )
  const all = found.map((pull) => ({
    number: pull.number,
    title: pull.title,
    state: pull.merged_at ? "merged" : pull.state,
    draft: pull.draft ?? false,
    author: pull.user?.login ?? null,
    head: pull.head.ref,
    base: pull.base.ref,
    labels: (pull.labels ?? []).map((label) => label.name),
    createdAt: pull.created_at ?? null,
    updatedAt: pull.updated_at ?? null,
  }))
  let shown = all.length
  const make = () =>
    JSON.stringify({
      state,
      count: shown,
      note: noteOf([
        shown < all.length &&
          `The list is cut after the ${shown} newest of ${all.length} pull requests, so the result fits ${resultChars} characters.`,
        all.length === count &&
          (count < discussionLimits.maxPullRequests
            ? `The list holds ${count} pull requests, the newest first. There may be more: give a larger limit, up to ${discussionLimits.maxPullRequests}.`
            : `The list holds the ${count} newest pull requests, the most that one read gives. There may be older ones: read one by its number with repo.pull_request.`),
      ]),
      pullRequests: all.slice(0, shown),
    })
  let text = make()
  while (text.length > resultChars && shown > 0) {
    shown -= 1
    text = make()
  }
  return text
}

const fileAnswer = z.object({
  filename: z.string(),
  status: z.string(),
  previous_filename: z.string().nullish(),
  // Not there for a binary file, or when GitHub finds the patch too large.
  patch: z.string().nullish(),
})

const changedFilesAnswer = z.object({ changed_files: z.int().nullish() })

/**
 * The diff of one pull request: the name of each changed file, and the patches
 * in the room that is left, each file with a fair share of it. So one large
 * file, such as a lockfile, cannot hide the others. The note says how many files
 * changed and what the cut left out. A number that belongs to an issue gives a
 * clear error.
 */
export async function readPullRequestDiff(
  client: GitHubReader | undefined,
  repo: string,
  number: number,
): Promise<string> {
  const what = `pull request ${number} of ${repo}`
  const missing = `Number ${number} may be an issue: read it with repo.issue.`
  const { changed_files: changed } = await getJson(
    client,
    repo,
    `pulls/${number}`,
    "pull_requests",
    what,
    changedFilesAnswer,
    missing,
  )
  const files: z.output<typeof fileAnswer>[] = []
  let names = 0
  for (let page = 1; page <= discussionLimits.maxFilePages; page++) {
    const answered = await getJson(
      client,
      repo,
      `pulls/${number}/files?per_page=${discussionLimits.filesPerPage}&page=${page}`,
      "pull_requests",
      `the files of ${what}`,
      z.array(fileAnswer),
      missing,
    )
    files.push(...answered)
    names += answered.reduce((sum, file) => sum + file.filename.length + 60, 0)
    // The next page cannot add a name that fits in this result.
    if (
      answered.length < discussionLimits.filesPerPage ||
      names > resultChars
    ) {
      break
    }
  }
  const { note, files: shown } = fitDiff(
    [],
    0,
    files,
    discussionLimits.githubFiles,
  )
  const total = Math.max(changed ?? 0, files.length)
  return JSON.stringify({
    note: noteOf([
      total > shown.length &&
        `The pull request changes ${total} files. The result lists ${shown.length}.`,
      note,
    ]),
    changedFiles: total,
    files: shown,
  })
}
