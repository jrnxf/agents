// The repository of a run with a workspace, as `pr.open` reaches it (M4 6.7).
// The service holds the name, the branch and the ticket, so the model chooses
// none of them. Steps 2 and 3 run in the mirror. Steps 4 and 5 run with the
// GitHub API: the client can only create, so no step can move a branch that
// exists, and no step runs `git push`.

import {
  ToolError,
  type PullRequestText,
  type Received,
  type ToolRepository,
} from "../define"
import { githubErrorBody, type GitHubClient } from "../github/app"
import type { Mirrors } from "./mirror"
import { GitHubError } from "../github/error"

export type RunRepositoryOptions = {
  github: Pick<GitHubClient, "create" | "request">
  mirrors: Pick<Mirrors, "receive" | "imported" | "blob">
  /** `owner/name` on GitHub. */
  name: string
  runId: string
  branch: string
  baseCommit: string
  ticket: { issue: number; attempt: number } | null
  /** The issue of a run from an issue label (M4 6.13). */
  issue?: number | null
}

// GitHub keeps a deleted path in a tree entry with no blob. The mode must
// still be a file mode.
const DELETED_MODE = "100644"

// An API refusal can repeat a credential. A 4xx is a ToolError
// with the message of GitHub, so the model sees why GitHub said no, for
// example a change to a workflow file with no Workflows permission. A 5xx
// stays a plain error: the model cannot act on it.
async function refusal(response: Response, what: string): Promise<Error> {
  const body = await githubErrorBody(response)
  const { message, errors } = (body ?? {}) as {
    message?: unknown
    errors?: unknown
  }
  const details = [
    message,
    ...(Array.isArray(errors)
      ? errors.map((error: unknown) =>
          typeof error === "string"
            ? error
            : (error as { message?: unknown } | null)?.message
        )
      : []),
  ].filter(
    (value): value is string => typeof value === "string" && value !== ""
  )
  const detail = details.length > 0 ? `: ${details.join(". ")}` : ""
  const text = `GitHub answered ${response.status} to ${what}${detail}.`
  return response.status >= 400 && response.status < 500
    ? new ToolError(text)
    : new GitHubError(response.status, text)
}

async function created<T>(
  response: Response,
  what: string,
  pick: (body: Record<string, unknown>) => T | undefined
): Promise<T> {
  if (response.status !== 201) throw await refusal(response, what)
  const value = pick((await response.json()) as Record<string, unknown>)
  if (value === undefined) {
    throw new Error(`The answer of GitHub to ${what} has no id.`)
  }
  return value
}

const stringField = (name: string) => (body: Record<string, unknown>) =>
  typeof body[name] === "string" ? body[name] : undefined

/**
 * The body of the pull request: `Closes #n` first for a ticket run (ticket
 * loop spec 5.7) and for a run from an issue label (M4 6.13).
 */
export function pullRequestBody(body: string, issue: number | null): string {
  return issue === null ? body : `Closes #${issue}\n\n${body}`
}

export function createRunRepository(
  options: RunRepositoryOptions
): ToolRepository {
  const { github, mirrors, name, runId, branch, baseCommit, ticket } = options
  const closes = ticket?.issue ?? options.issue ?? null
  const key = (callId: string) => ({
    repository: name,
    runId,
    callId,
    base: baseCommit,
  })

  async function findPullRequest() {
    const owner = name.split("/")[0]!
    const query = new URLSearchParams({
      head: `${owner}:${branch}`,
      state: "all",
      per_page: "1",
    })
    const response = await github.request(name, `pulls?${query}`, {
      permission: "pull_requests",
    })
    if (!response.ok) throw await refusal(response, "the list of pull requests")
    const [first] = (await response.json()) as { html_url?: unknown }[]
    return typeof first?.html_url === "string" ? { url: first.html_url } : null
  }

  // Step 4: one blob for each changed file, one tree on the base tree, and one
  // commit whose parent is the base commit.
  // Blobs, trees and commits are objects that no ref names, so a stop between
  // them leaves nothing on GitHub that anyone sees (M4 6.7).
  async function commitOf(
    work: Received,
    title: string,
    signal: AbortSignal | undefined
  ): Promise<string> {
    const entries = []
    for (const file of work.files) {
      signal?.throwIfAborted()
      if (file.blob === null || file.mode === null) {
        entries.push({
          path: file.path,
          mode: DELETED_MODE,
          type: "blob",
          sha: null,
        })
        continue
      }
      const bytes = await mirrors.blob(name, file.blob)
      const sha = await created(
        await github.create(name, "git/blobs", {
          content: Buffer.from(bytes).toString("base64"),
          encoding: "base64",
        }),
        `the blob of ${file.path}`,
        stringField("sha")
      )
      if (sha !== file.blob) {
        throw new Error(
          `GitHub stored ${file.path} as ${sha}, not as ${file.blob}.`
        )
      }
      entries.push({ path: file.path, mode: file.mode, type: "blob", sha })
    }
    signal?.throwIfAborted()
    const tree = await created(
      await github.create(name, "git/trees", {
        base_tree: work.baseTree,
        tree: entries,
      }),
      "the tree",
      stringField("sha")
    )
    // The same tree as the head of the workspace, or the commit is not the
    // work that the owner approved.
    if (tree !== work.headTree) {
      throw new Error(
        `The tree on GitHub (${tree}) is not the tree of the work (${work.headTree}).`
      )
    }
    // No author and no committer: GitHub writes the bot user of the App for
    // both, and signs the commit. The workspace names no one, so an agent
    // cannot put the name of the owner on the commit. GitHub also writes the
    // date, so a retry makes another commit: `createBranch` takes a branch on
    // the same tree and parent as its own.
    signal?.throwIfAborted()
    return created(
      await github.create(name, "git/commits", {
        message: title,
        tree,
        parents: [work.base],
      }),
      "the commit",
      stringField("sha")
    )
  }

  // Creates the branch. A branch that exists stays as it is: only a branch on
  // a commit of the same tree with the base as its one parent, from an earlier
  // try of this call, counts as made.
  async function createBranch(commit: string, work: Received) {
    const response = await github.create(name, "git/refs", {
      ref: `refs/heads/${branch}`,
      sha: commit,
    })
    if (response.status === 201) return "created"
    const error = await refusal(
      response,
      `the creation of the branch ${branch}`
    )
    if (response.status !== 422) throw error
    const existing = await existingBranchMatches(work)
    if (existing === null) throw error
    if (existing) return "existing"
    throw new ToolError(
      `The branch ${branch} exists on GitHub already, with other commits. The service never moves a branch that exists, so no pull request was opened. Tell the owner.`
    )
  }

  // The commit of the branch, or null when no branch exists.
  async function branchHead(): Promise<string | null> {
    const found = await github.request(name, `git/ref/heads/${branch}`)
    if (found.status === 404) {
      await found.body?.cancel()
      return null
    }
    if (!found.ok)
      throw await refusal(found, `the read of the branch ${branch}`)
    const ref = (await found.json()) as { object?: { sha?: unknown } }
    const sha = ref.object?.sha
    if (typeof sha !== "string") {
      throw new Error(
        `The answer of GitHub to the read of ${branch} has no commit id.`
      )
    }
    return sha
  }

  // Null when no branch exists. Otherwise checks its tree and parent.
  async function existingBranchMatches(
    work: Received
  ): Promise<boolean | null> {
    const sha = await branchHead()
    if (sha === null) return null
    const read = await github.request(name, `git/commits/${sha}`)
    if (!read.ok) throw await refusal(read, "the read of the branch commit")
    const head = (await read.json()) as {
      tree?: { sha?: unknown }
      parents?: { sha?: unknown }[]
    }
    return (
      head.tree?.sha === work.headTree &&
      head.parents?.length === 1 &&
      head.parents[0]?.sha === work.base
    )
  }

  async function defaultBranch(): Promise<string> {
    const response = await github.request(name, "")
    if (!response.ok)
      throw await refusal(response, "the read of the repository")
    const value = ((await response.json()) as { default_branch?: unknown })
      .default_branch
    if (typeof value !== "string") {
      throw new Error(`GitHub named no default branch of ${name}.`)
    }
    return value
  }

  async function openPullRequest(
    work: Received,
    text: PullRequestText,
    signal: AbortSignal | undefined
  ) {
    if (work.files.length === 0) {
      throw new ToolError(
        "The commits of the workspace change no file, so there is nothing to open a pull request for."
      )
    }
    const commit = await commitOf(work, text.title, signal)
    // The last check of the stop. From the branch on, the writes run to
    // their end, so a stop never leaves a branch with no pull request. Each
    // request has its own time limit in the GitHub client.
    signal?.throwIfAborted()
    const branchState = await createBranch(commit, work)
    if (branchState === "existing") {
      const earlier = await findPullRequest()
      if (earlier !== null) return earlier
    }
    // Step 5. No run number and no link to the run: the repository can be
    // public, and the run URL is a private address (ticket loop spec 5.7).
    const response = await github.create(name, "pulls", {
      title: text.title,
      body: pullRequestBody(text.body, closes),
      head: branch,
      base: await defaultBranch(),
    })
    if (response.status === 201) {
      const url = stringField("html_url")(
        (await response.json()) as Record<string, unknown>
      )
      if (url !== undefined) return { url }
      throw new Error("The answer of GitHub to the pull request has no URL.")
    }
    // An earlier try of this call opened it already.
    if (response.status === 422) {
      const error = await refusal(response, "the pull request")
      const found = await findPullRequest()
      if (found !== null) return found
      throw error
    }
    throw await refusal(response, "the pull request")
  }

  return {
    name,
    branch,
    ticket,
    baseCommit,
    receive: (callId, bundle, signal) =>
      mirrors.receive(key(callId), bundle, signal),
    imported: (commit, signal) =>
      mirrors.imported(
        { repository: name, runId, base: baseCommit },
        commit,
        signal
      ),
    openPullRequest: (work, text, signal) =>
      openPullRequest(work, text, signal),
    findPullRequest: () => findPullRequest(),
    hasBranch: async () => (await branchHead()) !== null,
  }
}
