// The `pr.open` tool (M4 6.7, ticket loop spec 5.7, interactive session
// 5.8). The model gives a title and a body. The service takes the commits of
// the workspace as a bundle and checks them in its mirror. The first call of
// a chat creates the branch of the chat with one commit and opens a pull
// request through the GitHub API (the create mode). A later call adds one
// commit to that branch while the pull request is open (the update mode). The
// model chooses no branch and no repository, and the run gives no run number
// and no run link to GitHub.

import { z } from "zod"

import { githubAppVariables } from "../config"
import {
  defineTool,
  KnownResult,
  ToolError,
  type ApprovalView,
  type ChangedFile,
  type GitHubRecord,
  type PullRequestMode,
  type PullRequestTarget,
  type Received,
  type ToolContext,
  type ToolRepository,
} from "../define"
import { bundleLimits } from "../repo/intake"
import { SandboxError } from "../sandbox/types"
import {
  checkFailedTimes,
  checkLimits,
  checkOf,
  runCheck,
  uncommitted,
} from "./check"
import { followOrKill, logFolder, REPO, sandboxOf } from "./sandbox"

export const prLimits = {
  /** The largest bundle of the work. The read from the sandbox stops there. */
  maxBundleBytes: bundleLimits.maxBytes,
  /** The time limit of the bundle command in the sandbox. */
  bundleSec: 120,
  /** The most files that the approval card lists. */
  listedFiles: 50,
} as const

const NAME = "pr.open"

const input = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .describe("The title of the pull request."),
  body: z
    .string()
    .max(60_000)
    .describe("The body of the pull request, in Markdown."),
})

// GitHub closes an issue when one of these words comes before a reference to
// it (closing keywords) in a pull request text. The commit messages of the
// workspace never reach GitHub: the service makes one commit with the title as
// its message.
//
// GitHub reads the rendered text, so the reference can be `#12`, `GH-12`,
// `owner/repo#12`, an issue URL, or any link to an issue: `[text](url)`,
// `[text][name]`, `[name]`, `<url>` or `<a href>`. A test on GitHub
// (2026-12-04) showed each of them. The check cannot follow a link, so it
// refuses a keyword before any `[` or `<`. A space, a tab or a colon can stand
// between the two.
const closingKeyword = new RegExp(
  String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b\s*:?\s*` +
    String.raw`(?:[[<]` +
    String.raw`|(?:[\w.-]+\/[\w.-]+)?#\d+` +
    String.raw`|GH-\d+` +
    String.raw`|(?:https?:\/\/)?(?:www\.)?github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+)`,
  "i",
)

/** The first closing keyword with its issue reference in a text, or null. */
export function findClosingKeyword(text: string): string | null {
  return closingKeyword.exec(text)?.[0] ?? null
}

/**
 * Refuses a closing keyword before an issue reference in the title or the
 * body. The model gets the error and can reword (ticket loop spec 5.7): the
 * service writes the only `Closes` line, for a ticket run and for a run from
 * an issue label.
 */
function refuseClosingKeywords(text: { title: string; body: string }): void {
  const places: [string, string][] = [
    ["the title", text.title],
    ["the body", text.body],
  ]
  for (const [place, value] of places) {
    const found = findClosingKeyword(value)
    if (found !== null) {
      throw new ToolError(
        `${place} holds "${found}". A closing keyword before an issue reference would close that issue when the pull request merges. Reword it (for example "for #12" or "see #12", and put no link right after the keyword), then call ${NAME} again.`,
      )
    }
  }
}

function repositoryOf(context: ToolContext): ToolRepository {
  const repository = sandboxOf(NAME, context).repository
  if (repository === undefined) {
    throw new Error(
      `${NAME} needs the GitHub App and the clone of the run, and this run has neither.`,
    )
  }
  return repository
}

// Step 1: a bundle of the commits after the base, made in the sandbox. The
// service reads only its bytes, and checks them in its mirror.
async function bundleOf(
  context: ToolContext,
  base: string,
): Promise<Uint8Array> {
  const sandbox = sandboxOf(NAME, context)
  // Its own command id: the approval view and the handler each make one.
  const commandId = `${context.toolCall.id}-bundle-${crypto.randomUUID()}`
  const folder = logFolder(commandId)
  const file = `${folder}/work.bundle`
  await sandbox.exec(
    commandId,
    [
      `cd ${REPO}`,
      `mkdir -p ${folder}`,
      `head=$(git rev-parse --verify --quiet 'HEAD^{commit}') || { echo "no commit"; exit 3; }`,
      `if [ "$head" = "${base}" ]; then echo "no new commit"; exit 4; fi`,
      `git bundle create --quiet ${file} ${base}..HEAD`,
    ].join("\n"),
    { timeoutSeconds: prLimits.bundleSec },
  )
  const status = await followOrKill(sandbox, commandId, prLimits.bundleSec, {
    signal: context.signal,
  })
  if (status.state !== "ended" || status.exitCode !== 0) {
    const output = status.output.trim().split("\n").slice(-5).join(" ")
    if (status.state === "ended" && status.exitCode === 4) {
      throw new ToolError(
        `The workspace has no commit after the base commit ${base}. Commit the work in ${REPO} first, then call ${NAME} again.`,
      )
    }
    throw new ToolError(
      `The bundle of the commits in ${REPO} failed: ${output}`,
    )
  }
  let bytes: Uint8Array | undefined
  try {
    bytes = await sandbox.readFile(file, prLimits.maxBundleBytes)
  } catch (error) {
    if (error instanceof SandboxError && error.code === "too_large") {
      throw new ToolError(
        `The commits are larger than ${prLimits.maxBundleBytes / 1024 / 1024} MiB as a bundle. Make the change smaller.`,
      )
    }
    throw error
  }
  if (bytes === undefined) {
    throw new Error(`The bundle ${file} is not in the sandbox.`)
  }
  return bytes
}

// What the handler refuses. Nothing was written to GitHub then.
function refuseCall(reason: string): never {
  throw new ToolError(
    `${reason} Nothing was written to GitHub. Call ${NAME} again so the owner can review the current commit.`,
  )
}

const targetShape = z.object({
  mode: z.enum(["create", "update"]),
  repository: z.string(),
  branch: z.string(),
  branchHead: z.string().nullable(),
  pullRequest: z.number().int().positive().nullable(),
})

/**
 * The commit and the target that the owner approved for this call, with the
 * text of its card. The sandbox can call the tool with no hook before it (M4
 * 6.7, design B), so the handler checks the approval itself and trusts no
 * other input.
 */
function approvedWork(
  text: { title: string; body: string },
  context: ToolContext,
): { commit: string; target: PullRequestTarget } {
  const approval = context.approvedCall
  if (approval === undefined) {
    // Also with the `auto` policy: no rule of the agent can skip the card.
    // A ticket run on a cleared repository gets a card that the service
    // approved (ticket loop spec 5.5).
    refuseCall(
      `${NAME} has no approval of the owner for this call, and it runs only with one, whatever the policy of the agent says.`,
    )
  }
  if (approval.commit === null) {
    refuseCall("The approval of this call names no imported commit.")
  }
  const target = targetShape.safeParse(approval.target)
  if (!target.success) {
    // Only a card from before the PR update task has no target.
    refuseCall(
      "The approval of this call names no branch and no mode, because the card is from before an update of the service. Call pr.open again.",
    )
  }
  const card = input.safeParse(approval.input)
  if (
    !card.success ||
    card.data.title !== text.title ||
    card.data.body !== text.body
  ) {
    refuseCall(
      "The title or the body of this call differs from the approved card.",
    )
  }
  return { commit: approval.commit, target: target.data }
}

/**
 * The mode of a call (5.8). A ticket run always takes the create mode, as
 * M4 6.7 says. Every other run takes the update mode when the service wrote
 * the branch of its chat already.
 */
function modeOf(
  repository: ToolRepository,
  record: GitHubRecord,
): PullRequestMode {
  return repository.ticket === null && record.branchHead !== null
    ? "update"
    : "create"
}

function targetOf(
  mode: PullRequestMode,
  record: GitHubRecord,
): PullRequestTarget {
  return {
    mode,
    repository: record.repository,
    branch: record.branch,
    branchHead: record.branchHead,
    pullRequest: record.pullRequest,
  }
}

/**
 * The gate (run profile spec 3.5): the check of the repository runs before
 * the bundle is imported. A failed step refuses the call with a KnownResult:
 * the call writes nothing, and the model gets the failed step. The service
 * ends the run with no pull request at the third refusal.
 */
async function gate(context: ToolContext): Promise<void> {
  const check = checkOf(context)
  if (check === null) return
  if ((await check.refusals()) >= checkLimits.maxRefusals) {
    throw new KnownResult(`${checkFailedTimes}. The run ends.`)
  }
  // The check runs on the files, and the pull request gets the commits. So
  // the check must see the files of the commits: no change outside them.
  const changes = await uncommitted(context, NAME)
  if (changes !== null) {
    throw new KnownResult(
      `${NAME} did not run: ${REPO} has changes that no commit holds, and the check must run on the commits that the pull request gets. Nothing was written to GitHub. Commit the changes, or remove them, then call ${NAME} again.\n\n${changes}`,
    )
  }
  const outcome = await runCheck(check, context, NAME)
  if (outcome.passed) return
  const refused = await check.refusals()
  throw new KnownResult(
    `${NAME} did not run: the check of the repository must pass first. Nothing was written to GitHub. Fix the work, commit it, and call ${NAME} again. The run ends with no pull request after ${checkLimits.maxRefusals} failed checks in ${NAME} (${refused} so far).\n\n${outcome.text}`,
  )
}

// The keyword check, then steps 1 to 3. The card of a rerun after a crash
// has the approval of its call: it reads that commit in the mirror, and
// never the workspace, so a commit after the first card changes nothing. The
// update mode lists the files that changed since the pushed commit.
async function prepare(
  text: { title: string; body: string },
  context: ToolContext,
): Promise<{
  repository: ToolRepository
  target: PullRequestTarget
  work: Received
}> {
  const approved =
    context.approvedCall === undefined ? null : approvedWork(text, context)
  const repository = repositoryOf(context)
  refuseClosingKeywords(text)
  if (approved === null) await gate(context)
  const record = await repository.record()
  const mode = modeOf(repository, record)
  const from = mode === "update" ? record.pushedCommit : null
  const work =
    approved === null
      ? await repository.receive(
          context.toolCall.id,
          await bundleOf(context, repository.baseCommit),
          from,
          context.signal,
        )
      : await repository.imported(approved.commit, from, context.signal)
  if (mode === "create" && work.files.length === 0) {
    throw new ToolError(
      "The commits of the workspace change no file, so there is nothing to open a pull request for.",
    )
  }
  return { repository, target: targetOf(mode, record), work }
}

// The branch on GitHub against the card: `moved` when its head is not the
// recorded head, `same` when its tree is the tree of the work (5.8 step 2).
type LiveBranch = { moved: boolean; same: boolean }

// The question and the effect of the card for each mode (5.8 step 2).
function cardText(target: PullRequestTarget, live: LiveBranch) {
  const where = `the branch \`${target.branch}\` of \`${target.repository}\``
  if (target.mode === "create") {
    return {
      question: "Open this pull request?",
      effect: `Creates 1 new branch in \`${target.repository}\` and opens 1 pull request. Nothing merges.`,
    }
  }
  // The branch is not at the recorded head: the handler checks the branch,
  // and writes nothing on GitHub (step 4).
  if (target.pullRequest !== null && live.moved) {
    return {
      question: `Check pull request #${target.pullRequest}?`,
      effect: `The branch \`${target.branch}\` is not at the commit that this chat wrote last. Writes nothing on GitHub.`,
    }
  }
  if (target.pullRequest !== null) {
    return {
      question: `Update pull request #${target.pullRequest}?`,
      effect: `Adds 1 commit to ${where}. Nothing merges.`,
    }
  }
  return {
    question: `Open a pull request from \`${target.branch}\`?`,
    effect:
      live.same && !live.moved
        ? `Opens 1 pull request from ${where}. Nothing merges.`
        : `Adds 1 commit to ${where} and opens 1 pull request from it. Nothing merges.`,
  }
}

// Step 3: the target of the card must still be the record of the chat.
function sameTarget(a: PullRequestTarget, b: PullRequestTarget): boolean {
  return (
    a.mode === b.mode &&
    a.repository === b.repository &&
    a.branch === b.branch &&
    a.branchHead === b.branchHead &&
    a.pullRequest === b.pullRequest
  )
}

function lineCount(files: readonly ChangedFile[]) {
  let added = 0
  let removed = 0
  for (const file of files) {
    added += file.added ?? 0
    removed += file.removed ?? 0
  }
  return `+${added} −${removed}`
}

function fileList(files: readonly ChangedFile[]): string {
  const shown = files.slice(0, prLimits.listedFiles).map((file) => {
    const lines =
      file.added === null ? "binary" : `+${file.added} −${file.removed ?? 0}`
    return `- \`${file.path}\` (${file.status}, ${lines})`
  })
  const more = files.length - shown.length
  if (more > 0) shown.push(`- and ${more} more`)
  return shown.join("\n")
}

// A path of `checkFiles` names a file, or a folder when it ends in `/`.
function underPath(path: string, entry: string): boolean {
  const folder = entry.endsWith("/") ? entry : `${entry}/`
  return path === entry || path.startsWith(folder)
}

function codes(paths: readonly string[]): string {
  return paths.map((path) => `\`${path}\``).join(", ")
}

/**
 * The lines of the card on a change that the owner must see (run profile
 * spec 3.3 and 3.5): a change to the run profile, which applies only after
 * a merge and an approval, and a change to a file of the check, which can
 * weaken the gate.
 */
export function profileLines(
  files: readonly ChangedFile[],
  checkFiles: readonly string[],
): string[] {
  const paths = files.map((file) => file.path)
  const profile = paths.filter((path) => underPath(path, ".agents/"))
  const check = paths.filter((path) =>
    checkFiles.some((entry) => underPath(path, entry)),
  )
  return [
    ...(profile.length === 0
      ? []
      : [
          `This pull request changes the run profile: ${codes(profile)}. It applies only after you merge it and approve it.`,
        ]),
    ...(check.length === 0
      ? []
      : [`This pull request changes a file of the check: ${codes(check)}.`]),
  ]
}

// The default branch for the head of the card. The card does not need it,
// so a failed read of GitHub leaves it out.
async function baseOf(repository: ToolRepository): Promise<string | null> {
  try {
    return await repository.baseBranch()
  } catch {
    return null
  }
}

// The card of a call (M4 6.4, 6.7). The fields and the body are for a
// client from before the review: the web shows the pull request and the
// changes.
async function card(
  text: { title: string; body: string },
  target: PullRequestTarget,
  work: Received,
  live: LiveBranch,
  context: ToolContext,
): Promise<ApprovalView> {
  const repository = repositoryOf(context)
  const [changes, base] = await Promise.all([
    repository.changes(work, context.signal),
    baseOf(repository),
  ])
  return {
    ...cardText(target, live),
    fields: [
      { label: "Repository", value: target.repository },
      { label: "Branch", value: target.branch },
      { label: "Title", value: text.title },
      { label: "Commit", value: work.head.slice(0, 12) },
      { label: "Files changed", value: String(work.files.length) },
      { label: "Lines", value: lineCount(work.files) },
    ],
    body: [
      ...profileLines(work.files, context.sandbox?.check?.files ?? []),
      fileList(work.files),
      text.body,
    ].join("\n\n"),
    // The approval row keeps them, and the handler publishes only that
    // commit, only to that target.
    commit: work.head,
    target,
    changes,
    pullRequest: {
      repository: target.repository,
      title: text.title,
      body: text.body,
      head: target.branch,
      base,
      number: target.pullRequest,
    },
  }
}

export function createPrOpenTool() {
  return defineTool({
    name: NAME,
    description: `Open a pull request with the commits of ${REPO} after the base commit of the clone, or add new commits to the open pull request of this chat. Commit the work first: changes that are not committed are not in it. The first call creates the branch of the chat (you do not choose it) with one commit of all the changes, with the title as its message, then opens the pull request against the default branch. When the chat has an open pull request, a call adds one commit with the changes since the last call to its branch, with the title and the body as its message, and the pull request text does not change. When that pull request is merged or closed, the call writes nothing and fails: the chat moves to a new branch on the head of the default branch, and the error gives the git rebase command for your work. Run it, then call again to open a new pull request. Do not write a closing keyword (close, fix, resolve and their forms) before an issue reference or a link in the title or the body: the call fails, and you can reword and try again. Returns the URL of the pull request, and \`action\` when the call wrote: \`opened\` or \`updated\`. Say that action in your result: a call that updated a pull request did not open it.`,
    effect: "write",
    needsSandbox: true,
    alwaysAsk: true,
    requires: githubAppVariables,
    input,
    // Steps 1 to 3 run when the card is made, so the card shows the files
    // that the service will commit (M4 6.4, 6.7).
    approval: async (text, context) => {
      const { target, work } = await prepare(text, context)
      if (target.mode === "create") {
        return card(text, target, work, { moved: false, same: false }, context)
      }
      // Step 2: the branch at the recorded head with the tree of the work
      // and a pull request writes nothing, so the call needs no card. A
      // rerun card after a crash has an approval, and its call ends the same
      // way. A branch that is not at the recorded head gets the card, and the
      // handler says why (step 4).
      const repository = repositoryOf(context)
      const head = await repository.branchHead()
      const live = {
        moved: head?.commit !== target.branchHead,
        same: head?.tree === work.headTree,
      }
      if (!live.moved && live.same && target.pullRequest !== null) {
        const pull = await repository.pullRequest(target.pullRequest)
        if (pull.state !== "open") {
          await repository.renew(pull, context.signal)
        }
        throw new KnownResult(
          `The pull request #${pull.number} of this chat holds these commits already, so nothing was written: ${pull.url}`,
        )
      }
      return card(text, target, work, live, context)
    },
    // The write record of the call attempt and the head of the branch tell
    // the result (5.8). A result that is not known asks the owner for a
    // rerun (M4 6.5).
    reconcile: async (context) =>
      repositoryOf(context).reconcile({
        toolUseId: context.toolCall.id,
        attempt: context.toolCall.attempt ?? 1,
      }),
    // The handler reads only the approved commit in the mirror. The
    // workspace is never read again, so a commit after the card changes
    // nothing (M4 6.7).
    handler: async (text, context) => {
      const { commit, target } = approvedWork(text, context)
      const repository = repositoryOf(context)
      refuseClosingKeywords(text)
      const call = {
        toolUseId: context.toolCall.id,
        attempt: context.toolCall.attempt ?? 1,
      }
      try {
        // Step 3: the record of the chat must be the one of the card.
        const record = await repository.record()
        const now = targetOf(modeOf(repository, record), record)
        if (!sameTarget(now, target)) {
          throw new ToolError(
            `The pull request of this chat changed after the approval. Call ${NAME} again.`,
          )
        }
        const from = target.mode === "update" ? record.pushedCommit : null
        const work = await repository.imported(commit, from, context.signal)
        return target.mode === "create"
          ? await repository.openPullRequest(work, text, call, context.signal)
          : await repository.updatePullRequest(
              work,
              text,
              call,
              target,
              context.signal,
            )
      } catch (error) {
        // The stop itself is thrown only before the first write that anyone
        // sees (M4 6.7), so nothing was written. A stop for a deploy then
        // does not fail the run. Any other error keeps its own message.
        if (
          context.signal?.aborted === true &&
          error === context.signal.reason
        ) {
          refuseCall("The service stopped before it wrote the branch.")
        }
        throw error
      }
    },
  })
}

export const prOpen = createPrOpenTool()
