// The repository of a run with a workspace, as `pr.open` reaches it (M4 6.7,
// interactive session 5.8). The service holds the name, the branch and the
// ticket, so the model chooses none of them. Steps 2 and 3 run in the mirror.
// The GitHub writes run with the GitHub API. The create mode creates the
// branch of the chat. The update mode moves that branch by one commit whose
// parent is the head that the service last wrote, with `updateRefs` (4.2).
// A write record comes before each write of the branch, so recovery after a
// crash compares exact commits. No step runs `git push`.

import {
  ReconcileError,
  ToolError,
  type CallAttempt,
  type GitHubRecord,
  type PullRequestResult,
  type PullRequestState,
  type PullRequestTarget,
  type PullRequestText,
  type Received,
  type ToolRepository,
} from "../define"
import {
  githubErrorBody,
  type GitHubClient,
  type GitIdentity,
} from "../github/app"
import { GitHubError } from "../github/error"
import { REPO } from "../tools/sandbox"

import type { GitHubWrite } from "../db/github-writes"
import type { Mirrors } from "./mirror"

/**
 * The records of the workspace row of the run and of its GitHub writes. The
 * service backs them with the database (platform/db/github-writes.ts).
 */
export type GitHubRecords = {
  /** The GitHub record of the workspace row of the run. */
  read(): Promise<GitHubRecord>
  /** Stores a write record before the write of the branch. */
  writing(write: Omit<GitHubWrite, "done">): Promise<void>
  /** The write record of one call attempt of the run, or null. */
  write(call: CallAttempt): Promise<GitHubWrite | null>
  /** The write record of the branch that is not done, with this head after. */
  late(afterOid: string): Promise<GitHubWrite | null>
  /**
   * Marks a write done and records its head in the row, in one step. With
   * `keepPushedCommit`, the row keeps its pushed commit.
   */
  landed(
    write: GitHubWrite,
    options?: { keepPushedCommit: boolean },
  ): Promise<void>
  /** Records the number of the pull request of the chat in the row. */
  pullRequest(number: number): Promise<void>
}

/**
 * The owner as the author of a commit, and the bot user of the App as its
 * committer, read for the repository of the commit.
 */
export type CommitIdentity = {
  author: GitIdentity
  committer: (repo: string) => Promise<GitIdentity>
}

export type RunRepositoryOptions = {
  github: Pick<GitHubClient, "create" | "request" | "moveBranch">
  mirrors: Pick<Mirrors, "receive" | "imported" | "changes" | "blob" | "pin">
  records: GitHubRecords
  agentId: string
  /** `owner/name` on GitHub. */
  name: string
  runId: string
  branch: string
  baseCommit: string
  ticket: { issue: number; attempt: number } | null
  /** The issue of a run from an issue label (M4 6.13). */
  issue?: number | null
  /** True when the run took its branch from an earlier run of its chat. */
  inherited: boolean
  /**
   * The author and the committer of each commit. With none, the commit
   * names neither, and GitHub writes the bot user of the App for both.
   */
  commitIdentity?: CommitIdentity
  /**
   * After the pull request of the chat merged or closed (interactive session
   * 5.8): takes the head of the default branch into the mirror and into the
   * clone in the sandbox, then moves the workspace row of this run off the
   * branch `from`, to a new branch on that commit with no GitHub record.
   * Returns the new branch and base commit, and the ref of that commit in
   * the clone. A stop before the row changes leaves the row as it was.
   */
  renew(
    from: string,
    signal: AbortSignal | undefined,
  ): Promise<{ branch: string; baseCommit: string; ref: string }>
  /**
   * Takes one more ref of the repository into the mirror and into the clone
   * in the sandbox, after `base` (repo.fetch_ref), and returns its commit.
   * With none, `fetchRef` throws.
   */
  fetchRef?(
    source: string,
    to: string,
    base: string,
    signal: AbortSignal | undefined,
  ): Promise<string>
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
            : (error as { message?: unknown } | null)?.message,
        )
      : []),
  ].filter(
    (value): value is string => typeof value === "string" && value !== "",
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
  pick: (body: Record<string, unknown>) => T | undefined,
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

// The number and the URL of a pull request in an answer of GitHub.
function pullOf(
  body: Record<string, unknown> | undefined,
): { number: number; url: string } | undefined {
  const number = body?.number
  const url = body?.html_url
  // The row takes the number, and its check wants a positive whole number.
  return Number.isInteger(number) &&
    (number as number) > 0 &&
    typeof url === "string"
    ? { number: number as number, url }
    : undefined
}

/**
 * The body of the pull request: `Closes #n` first for a ticket run (ticket
 * loop spec 5.7) and for a run from an issue label (M4 6.13).
 */
export function pullRequestBody(body: string, issue: number | null): string {
  return issue === null ? body : `Closes #${issue}\n\n${body}`
}

/** The message of the commit of the update mode: the title, then the body. */
export function updateMessage(text: PullRequestText): string {
  const body = text.body.trim()
  return body === "" ? text.title : `${text.title}\n\n${body}`
}

export function createRunRepository(
  options: RunRepositoryOptions,
): ToolRepository {
  const { github, mirrors, records, name, runId, ticket } = options
  // A merged or closed pull request moves the chat to a new branch on a new
  // base (5.8), so the next call of this run opens a new pull request.
  let { branch, baseCommit, inherited } = options
  const closes = ticket?.issue ?? options.issue ?? null
  const key = (from: string | null) => ({
    repository: name,
    runId,
    base: baseCommit,
    ...(from === null ? {} : { from }),
  })

  // The pull request from the branch, or null. `open` asks only for an open
  // one: GitHub refuses a second open pull request of one branch.
  async function findPullRequest(
    state: "open" | "all",
  ): Promise<{ number: number; url: string } | null> {
    const [owner] = name.split("/")
    if (owner === undefined) throw new Error(`${name} names no owner.`)
    const query = new URLSearchParams({
      head: `${owner}:${branch}`,
      state,
      per_page: "1",
    })
    const response = await github.request(name, `pulls?${query}`, {
      permission: "pull_requests",
    })
    if (!response.ok) throw await refusal(response, "the list of pull requests")
    const [first] = (await response.json()) as Record<string, unknown>[]
    if (first === undefined) return null
    const pull = pullOf(first)
    // Not "no pull request": the chat would open a second one.
    if (pull === undefined) {
      throw new Error(
        `The answer of GitHub to the list of pull requests of ${branch} has no number or no URL.`,
      )
    }
    return pull
  }

  async function pullRequest(number: number): Promise<PullRequestState> {
    const response = await github.request(name, `pulls/${number}`, {
      permission: "pull_requests",
    })
    if (!response.ok) {
      throw await refusal(response, `the read of the pull request #${number}`)
    }
    const body = (await response.json()) as {
      html_url?: unknown
      state?: unknown
      merged?: unknown
      head?: { ref?: unknown; sha?: unknown }
    }
    if (
      typeof body.html_url !== "string" ||
      typeof body.head?.ref !== "string"
    ) {
      throw new Error(
        `The answer of GitHub to the pull request #${number} has no URL or no head.`,
      )
    }
    return {
      number,
      url: body.html_url,
      state:
        body.merged === true
          ? "merged"
          : body.state === "open"
            ? "open"
            : "closed",
      head: body.head.ref,
      headCommit: typeof body.head.sha === "string" ? body.head.sha : null,
    }
  }

  // Step 4 of M4 6.7 and step 6 of 5.8: one blob for each changed file, one
  // tree on the tree of the parent, and one commit with that one parent.
  // Blobs, trees and commits are objects that no ref names, so a stop between
  // them leaves nothing on GitHub that anyone sees (M4 6.7).
  async function commitOf(
    work: Received,
    message: string,
    parent: string,
    signal: AbortSignal | undefined,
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
        stringField("sha"),
      )
      if (sha !== file.blob) {
        throw new Error(
          `GitHub stored ${file.path} as ${sha}, not as ${file.blob}.`,
        )
      }
      entries.push({ path: file.path, mode: file.mode, type: "blob", sha })
    }
    signal?.throwIfAborted()
    // No changed file: the tree is the base tree, and GitHub refuses a tree
    // with no entries.
    const tree =
      entries.length === 0
        ? work.baseTree
        : await created(
            await github.create(name, "git/trees", {
              base_tree: work.baseTree,
              tree: entries,
            }),
            "the tree",
            stringField("sha"),
          )
    // The same tree as the head of the workspace, or the commit is not the
    // work that the owner approved.
    if (tree !== work.headTree) {
      throw new Error(
        `The tree on GitHub (${tree}) is not the tree of the work (${work.headTree}).`,
      )
    }
    // The owner is the author and the bot user of the App is the committer,
    // both from the service. The workspace names no one, so the owner's name
    // goes only on an approved commit: the owner's card, or the service's
    // approval of a ticket run on a cleared repository (coding agent spec 6.7
    // step 4). GitHub does not sign a commit with a custom author. The
    // committer goes out too, or GitHub writes the author in its place. With no owner identity, GitHub writes the bot user
    // for both and signs the commit. GitHub also writes the date, so a retry
    // makes another commit.
    const identity =
      options.commitIdentity === undefined
        ? {}
        : {
            author: options.commitIdentity.author,
            committer: await options.commitIdentity.committer(name),
          }
    signal?.throwIfAborted()
    return created(
      await github.create(name, "git/commits", {
        message,
        tree,
        parents: [parent],
        ...identity,
      }),
      "the commit",
      stringField("sha"),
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
        `The answer of GitHub to the read of ${branch} has no commit id.`,
      )
    }
    return sha
  }

  // The tree and the parents of a commit of the branch on GitHub.
  async function readCommit(sha: string) {
    const read = await github.request(name, `git/commits/${sha}`)
    if (!read.ok) throw await refusal(read, "the read of the branch commit")
    return (await read.json()) as {
      tree?: { sha?: unknown }
      parents?: { sha?: unknown }[]
    }
  }

  // True when the commit has this tree and the base commit as its one parent:
  // an earlier try of the create mode from before its write record.
  async function sameWork(sha: string, work: Received): Promise<boolean> {
    const head = await readCommit(sha)
    return (
      head.tree?.sha === work.headTree &&
      head.parents?.length === 1 &&
      head.parents[0]?.sha === work.base
    )
  }

  // Step 9: the write is done, and the row records its head. A write of an
  // earlier run of the chat also gets its imported commit pinned under this
  // run, so the next call can diff from it. The mirror can have lost that
  // commit: the sweeper drops the refs of a run with its workspace. Then the
  // row keeps its pushed commit, which this run pinned at its copy. A diff
  // from it gives the same tree, and lists the files of the late write again.
  async function land(write: GitHubWrite) {
    if (write.runId !== runId) {
      const pinned = await mirrors
        .pin({
          agentId: options.agentId,
          repository: name,
          runId,
          branch,
          baseCommit,
          pushedCommit: write.importCommit,
        })
        .then(
          () => true,
          () => false,
        )
      if (!pinned) {
        await records.landed(write, { keepPushedCommit: true })
        return
      }
    }
    await records.landed(write)
  }

  // A head of the branch that this call did not expect: a write of an earlier
  // call of this chat that landed late, which the row now records, or a
  // commit that this chat did not make.
  async function unexpected(
    head: string | null,
    foreign: string,
  ): Promise<never> {
    if (head === null) {
      throw new ToolError(
        `The branch ${branch} is not on GitHub any more. Tell the owner.`,
      )
    }
    const late = await records.late(head)
    if (late !== null) {
      await land(late)
      throw new ToolError(
        "An earlier update of this chat landed late. Call pr.open again.",
      )
    }
    throw new ToolError(foreign)
  }

  // A pull request of the chat that merged or closed (5.8). A ticket run
  // never takes the update mode, and keeps one pull request. Any other chat
  // moves to a new branch on the head of the default branch, and the model
  // rebases its work there. Nothing is written to GitHub, and the next call
  // takes the create mode.
  async function renew(
    pull: PullRequestState,
    signal: AbortSignal | undefined,
  ): Promise<never> {
    if (ticket !== null) {
      throw new ToolError(
        `The pull request #${pull.number} is ${pull.state}. Start a new run for more changes.`,
      )
    }
    const { pushedCommit } = await records.read()
    const oldBase = baseCommit
    const next = await options.renew(branch, signal)
    branch = next.branch
    baseCommit = next.baseCommit
    inherited = false
    // After a merge, the default branch holds the work up to the pushed
    // commit. After a close, it holds none of it.
    const merged = pull.state === "merged" && pushedCommit !== null
    const move = merged
      ? `Move the commits after ${pushedCommit}, the last commit that pr.open sent, onto it`
      : "Move all the work of this chat onto it"
    throw new ToolError(
      `The pull request #${pull.number} is ${pull.state}, so nothing was written to GitHub. This chat now has a new branch from the head of the default branch, the commit ${next.baseCommit}, which ${REPO} holds as ${next.ref}. ${move}: cd ${REPO} && git rebase --onto ${next.baseCommit} ${merged ? pushedCommit : oldBase}. Fix any conflict, then call pr.open again: it opens a new pull request.`,
    )
  }

  // Step 5: the pull request of the chat, which must be open and from the
  // branch.
  async function openOfChat(
    number: number,
    signal: AbortSignal | undefined,
  ): Promise<PullRequestState> {
    const found = await pullRequest(number)
    if (found.state !== "open") return renew(found, signal)
    if (found.head !== branch) {
      throw new ToolError(
        `The pull request #${found.number} is not from the branch ${branch}. Tell the owner.`,
      )
    }
    return found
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

  // Step 5 of M4 6.7: the pull request from the branch. No run number and no
  // link to the run: the repository can be public, and the run URL is a
  // private address (ticket loop spec 5.7). An answer of 422 means that an
  // earlier try opened it already.
  async function openFromBranch(
    text: PullRequestText,
  ): Promise<{ number: number; url: string }> {
    const response = await github.create(name, "pulls", {
      title: text.title,
      body: pullRequestBody(text.body, closes),
      head: branch,
      base: await defaultBranch(),
    })
    if (response.status === 201) {
      const pull = pullOf((await response.json()) as Record<string, unknown>)
      if (pull !== undefined) return pull
      throw new Error("The answer of GitHub to the pull request has no URL.")
    }
    if (response.status === 422) {
      const error = await refusal(response, "the pull request")
      const found = await findPullRequest("open")
      if (found !== null) return found
      throw error
    }
    throw await refusal(response, "the pull request")
  }

  // Opens the pull request from the branch and records its number, in the
  // create mode and in the update mode. GitHub opens it on the head at the
  // time of the request, so the head must still be `head` after it.
  async function openOnHead(
    text: PullRequestText,
    head: string,
  ): Promise<PullRequestResult> {
    const opened = await openFromBranch(text)
    await records.pullRequest(opened.number)
    const now = await branchHead()
    if (now !== head) {
      await unexpected(
        now,
        `The pull request #${opened.number} opened, but the branch has a commit that this chat did not make. Tell the owner.`,
      )
    }
    return { url: opened.url, action: "opened" }
  }

  // The create mode (M4 6.7, with the write record of 5.8). It never moves a
  // branch that exists.
  async function openPullRequest(
    work: Received,
    text: PullRequestText,
    call: CallAttempt,
    signal: AbortSignal | undefined,
  ): Promise<PullRequestResult> {
    if (work.files.length === 0) {
      throw new ToolError(
        "The commits of the workspace change no file, so there is nothing to open a pull request for.",
      )
    }
    const commit = await commitOf(work, text.title, work.base, signal)
    // The last check of the stop. From the write record on, the writes run
    // to their end, so a stop never leaves a branch with no pull request.
    // Each request has its own time limit in the GitHub client.
    signal?.throwIfAborted()
    const write: GitHubWrite = {
      ...call,
      runId,
      repository: name,
      branch,
      importCommit: work.head,
      beforeOid: null,
      afterOid: commit,
      done: false,
    }
    await records.writing(write)
    const response = await github.create(name, "git/refs", {
      ref: `refs/heads/${branch}`,
      sha: commit,
    })
    // The write of the service to take for the branch, or null when the
    // branch is the same work from before the records, which the pull
    // request takes and the row does not record.
    let own: GitHubWrite | null = write
    if (response.status !== 201) {
      const error = await refusal(
        response,
        `the creation of the branch ${branch}`,
      )
      if (response.status !== 422) throw error
      const head = await branchHead()
      if (head === null) throw error
      // Only the exact commit of a write record counts as a write of the
      // service: its answer was lost, and it landed (section 13).
      own = head === commit ? write : await records.late(head)
      if (own === null && !(await sameWork(head, work))) {
        throw new ToolError(
          inherited
            ? "The pull request of this chat opened before the service could update it. Start a new run for more changes."
            : `The branch ${branch} exists on GitHub already, with other commits. The service never moves a branch that exists, so no pull request was opened. Tell the owner.`,
        )
      }
      if (own === null) {
        const earlier = await findPullRequest("all")
        if (earlier !== null) return { url: earlier.url }
      }
      // The late write of another call, with other work: the branch holds
      // that work, not the work on this card. The next call updates it.
      if (own !== null && own !== write && own.importCommit !== work.head) {
        await land(own)
        throw new ToolError(
          "An earlier pr.open of this chat landed late. Call pr.open again.",
        )
      }
    }
    // Before the pull request: after a cut here, the next call of the chat
    // goes on in the update mode and opens it.
    if (own === null) {
      return { url: (await openFromBranch(text)).url, action: "opened" }
    }
    await land(own)
    return openOnHead(text, own.afterOid)
  }

  // The update mode, steps 4 to 10 of 5.8. The card checked the target
  // against the row (step 3) before this runs.
  async function updatePullRequest(
    work: Received,
    text: PullRequestText,
    call: CallAttempt,
    target: PullRequestTarget,
    signal: AbortSignal | undefined,
  ): Promise<PullRequestResult> {
    const before = target.branchHead
    if (before === null) {
      throw new Error("The update mode needs the recorded head of the branch.")
    }
    // Step 4: the branch must be at the head that the service last wrote.
    const head = await branchHead()
    if (head === null) {
      throw new ToolError(
        `The branch ${branch} is not on GitHub any more, so nothing was written. Tell the owner.`,
      )
    }
    if (head !== before) {
      await unexpected(
        head,
        "The branch has a commit that this chat did not make. Tell the owner.",
      )
    }
    // Step 5. A row with no number can come from a cut after the pull
    // request opened and before the row recorded it. The branch is the one
    // of the chat, so its pull request in any state is the one of the chat.
    let number = target.pullRequest
    if (number === null) {
      number = (await findPullRequest("all"))?.number ?? null
      if (number !== null) await records.pullRequest(number)
    }
    let pull = number === null ? null : await openOfChat(number, signal)
    // The tree of the branch head, not the diff: after a late write whose
    // import the mirror lost, the diff is from an older commit (step 9).
    const same = (await readCommit(before)).tree?.sha === work.headTree
    // Step 6, before the first write that anyone sees: blobs, a tree and a
    // commit are objects that no ref names.
    const commit = same
      ? null
      : await commitOf(work, updateMessage(text), before, signal)
    // The last check of the stop. From here the writes run to their end.
    signal?.throwIfAborted()
    // Step 5 again: the pull request can close during step 6, which sends a
    // request for each file. The move comes right after this read.
    if (pull !== null && commit !== null) {
      pull = await openOfChat(pull.number, signal)
    }
    if (commit === null) {
      // With no pull request: a cut after the branch of the create mode.
      return pull === null ? openOnHead(text, before) : { url: pull.url }
    }
    // Step 7: the write record, before the move.
    const write: GitHubWrite = {
      ...call,
      runId,
      repository: name,
      branch,
      importCommit: work.head,
      beforeOid: before,
      afterOid: commit,
      done: false,
    }
    await records.writing(write)
    // Step 8: GitHub moves the branch only from `before`, as a fast-forward.
    const moved = await github
      .moveBranch(name, { branch, before, after: commit })
      .catch((error: unknown) => ({ lost: error }))
    if (!("moved" in moved)) {
      // A lost answer, or an error of GitHub that can come after the move.
      // The head tells. The record stays not done until the head is the
      // commit, so a move that lands later is still known (step 4).
      const now = await branchHead()
      if (now === before) {
        throw new ToolError(
          "refused" in moved
            ? `GitHub refused to move the branch ${branch}, so it did not change: ${moved.refused}`
            : `The answer of GitHub to the move of the branch ${branch} was lost, and the branch did not move. Call pr.open again.`,
        )
      }
      if (now !== commit) {
        await unexpected(
          now,
          `The branch ${branch} now holds a commit that this chat did not make, so the update did not land. Tell the owner.`,
        )
      }
    }
    // Step 9.
    await land(write)
    // The pull request opens after the move, so it opens on the approved
    // commit, and a branch that changed before the move gets none.
    if (pull === null) return openOnHead(text, commit)
    // Step 10: GitHub cannot tie the move to the state of the pull request.
    // The commit landed, so a failed read does not fail the call.
    const after = await pullRequest(pull.number).catch(() => null)
    if (after === null) {
      return {
        url: pull.url,
        action: "updated",
        note: `The commit is on the branch. The service could not read the state of the pull request #${pull.number} after the move.`,
      }
    }
    if (after.state === "closed") {
      return {
        url: pull.url,
        note: `The commit is on the branch, but the pull request #${pull.number} is closed. Nothing merged.`,
      }
    }
    if (after.state === "merged") {
      // GitHub keeps the head of a merged pull request at its merge.
      return {
        url: pull.url,
        note:
          after.headCommit === null
            ? `The commit is on the branch, but the pull request #${pull.number} is merged. The service cannot tell if the merge holds the commit.`
            : after.headCommit === commit
              ? `The pull request #${pull.number} merged with this commit.`
              : `The commit is on the branch, but the pull request #${pull.number} merged before it, so the merge does not hold it.`,
      }
    }
    return { url: pull.url, action: "updated" }
  }

  // The result of a call whose write landed: the pull request of the chat.
  // With none, the call stopped before it, and the result is not known.
  async function landedResult(): Promise<PullRequestResult> {
    const record = await records.read()
    if (record.pullRequest !== null) {
      return { url: (await pullRequest(record.pullRequest)).url }
    }
    const found = await findPullRequest("open")
    if (found !== null) return { url: found.url }
    throw new Error(`The branch ${branch} moved, and it has no pull request.`)
  }

  // After a crash (5.8): the write record of the call attempt and the head of
  // the branch. It compares exact commits, so it never takes a commit that
  // the service did not write.
  async function reconcile(
    call: CallAttempt,
  ): Promise<PullRequestResult | null> {
    const write = await records.write(call)
    if (write === null) {
      // The create mode stores its record before the branch, so no record
      // means no write. The update mode opens the pull request of a branch
      // with the same tree and no pull request with no write record, so the
      // owner decides on a rerun.
      const record = await records.read()
      if (ticket !== null || record.branchHead === null) return null
      throw new Error("The call has no write record.")
    }
    if (write.done) return landedResult()
    const head = await branchHead()
    if (head === write.afterOid) {
      await land(write)
      return landedResult()
    }
    if (write.beforeOid === null) {
      // The create mode, and the branch is not its commit. No branch means
      // no write. A branch on another commit holds the same work from before
      // the write records, or other work. Only the handler can tell them
      // apart, so the owner decides on a rerun (M4 6.5).
      if (head === null) return null
      throw new Error(
        `The branch ${branch} holds the commit ${head}, which this call did not write.`,
      )
    }
    if (head === write.beforeOid) {
      throw new Error(`The branch ${branch} did not move.`)
    }
    throw new ReconcileError(
      `The branch ${branch} holds the commit ${head ?? "of no branch"}, which this call did not write. Tell the owner.`,
    )
  }

  return {
    name,
    get branch() {
      return branch
    },
    ticket,
    get baseCommit() {
      return baseCommit
    },
    renew: (pull, signal) => renew(pull, signal),
    record: () => records.read(),
    receive: (callId, bundle, from, signal) =>
      mirrors.receive({ ...key(from), callId }, bundle, signal),
    imported: (commit, from, signal) =>
      mirrors.imported(key(from), commit, signal),
    changes: (work, signal) => mirrors.changes(name, work, signal),
    fetchRef: (source, to, signal) => {
      if (options.fetchRef === undefined) {
        throw new Error("This run cannot fetch a ref into its clone.")
      }
      return options.fetchRef(source, to, baseCommit, signal)
    },
    baseBranch: () => defaultBranch(),
    pullRequest: (number) => pullRequest(number),
    branchHead: async () => {
      const commit = await branchHead()
      if (commit === null) return null
      const tree = (await readCommit(commit)).tree?.sha
      if (typeof tree !== "string") {
        throw new Error(
          `The answer of GitHub to the read of ${commit} has no tree.`,
        )
      }
      return { commit, tree }
    },
    openPullRequest: (work, text, call, signal) =>
      openPullRequest(work, text, call, signal),
    updatePullRequest: (work, text, call, target, signal) =>
      updatePullRequest(work, text, call, target, signal),
    reconcile: (call) => reconcile(call),
  }
}
