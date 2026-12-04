// The `pr.open` tool (M4 6.7, ticket loop spec 5.7). The model gives a title
// and a body. The service takes the commits of the workspace as a bundle,
// checks them in its mirror, and creates one new branch with one commit and a
// pull request through the GitHub API. The model chooses no branch and no
// repository, and the run gives no run number and no run link to GitHub.

import { z } from "zod"

import {
  defineTool,
  ToolError,
  type ChangedFile,
  type Received,
  type ToolContext,
  type ToolRepository,
} from "../define"
import { githubAppVariables } from "../config"
import { SandboxError } from "../sandbox/types"
import { follow, logFolder, REPO, sandboxOf } from "./sandbox"

export const prLimits = {
  /** The largest bundle of the work. No data supports the value (M4 6.7). */
  maxBundleBytes: 50 * 1024 * 1024,
  /** The time limit of the bundle command in the sandbox. */
  bundleSec: 120,
  /** The most files that the approval card lists. */
  listedFiles: 50,
} as const

const NAME = "pr.open"
const COMMIT_FIELD = "Workspace commit"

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
  "i"
)

/** The first closing keyword with its issue reference in a text, or null. */
export function findClosingKeyword(text: string): string | null {
  return closingKeyword.exec(text)?.[0] ?? null
}

/**
 * Refuses a closing keyword before an issue reference in the title or the
 * body. The model gets the error and can reword (ticket loop spec 5.7): the
 * service writes the only `Closes` line, for a ticket run.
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
        `${place} holds "${found}". A closing keyword before an issue reference would close that issue when the pull request merges. Reword it (for example "for #12" or "see #12", and put no link right after the keyword), then call ${NAME} again.`
      )
    }
  }
}

function repositoryOf(context: ToolContext): ToolRepository {
  const repository = sandboxOf(NAME, context).repository
  if (repository === undefined) {
    throw new Error(
      `${NAME} needs the GitHub App and the clone of the run, and this run has neither.`
    )
  }
  return repository
}

// Step 1: a bundle of the commits after the base, made in the sandbox. The
// service reads only its bytes, and checks them in its mirror.
async function bundleOf(
  context: ToolContext,
  base: string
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
    { timeoutSeconds: prLimits.bundleSec }
  )
  const status = await follow(sandbox, commandId, prLimits.bundleSec, {
    signal: context.signal,
  })
  if (status.state !== "ended" || status.exitCode !== 0) {
    const output = status.output.trim().split("\n").slice(-5).join(" ")
    if (status.state === "ended" && status.exitCode === 4) {
      throw new ToolError(
        `The workspace has no commit after the base commit ${base}. Commit the work in ${REPO} first, then call ${NAME} again.`
      )
    }
    throw new ToolError(
      `The bundle of the commits in ${REPO} failed: ${output}`
    )
  }
  let bytes: Uint8Array | undefined
  try {
    bytes = await sandbox.readFile(file, prLimits.maxBundleBytes)
  } catch (error) {
    if (error instanceof SandboxError && error.code === "too_large") {
      throw new ToolError(
        `The commits are larger than ${prLimits.maxBundleBytes / 1024 / 1024} MB as a bundle. Make the change smaller.`
      )
    }
    throw error
  }
  if (bytes === undefined) {
    throw new Error(`The bundle ${file} is not in the sandbox.`)
  }
  return bytes
}

// The keyword check, then steps 1 to 3.
async function prepare(
  text: { title: string; body: string },
  context: ToolContext
): Promise<{ repository: ToolRepository; work: Received }> {
  const repository = repositoryOf(context)
  refuseClosingKeywords(text)
  const work = await repository.receive(
    context.toolCall.id,
    await bundleOf(context, repository.baseCommit),
    context.signal
  )
  if (work.files.length === 0) {
    throw new ToolError(
      "The commits of the workspace change no file, so there is nothing to open a pull request for."
    )
  }
  return { repository, work }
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

export function createPrOpenTool() {
  return defineTool({
    name: NAME,
    description: `Open a pull request with the commits of ${REPO} after the base commit of the clone. Commit the work first: changes that are not committed are not in it. The service creates the branch (you do not choose it) with one commit of all the changes, with the title as its message, then opens the pull request against the default branch. Do not write a closing keyword (close, fix, resolve and their forms) before an issue reference or a link in the title or the body: the call fails, and you can reword and try again. Returns the URL of the pull request.`,
    effect: "write",
    needsSandbox: true,
    requires: githubAppVariables,
    input,
    // Steps 1 to 3 run when the card is made, so the card shows the files
    // that the service will commit (M4 6.4, 6.7).
    approval: async (text, context) => {
      const { repository, work } = await prepare(text, context)
      return {
        question: "Open this pull request?",
        effect: `Creates 1 new branch in \`${repository.name}\` and opens 1 pull request. Nothing merges.`,
        fields: [
          { label: "Repository", value: repository.name },
          { label: "Branch", value: repository.branch },
          { label: "Title", value: text.title },
          { label: COMMIT_FIELD, value: work.head },
          { label: "Files changed", value: String(work.files.length) },
          { label: "Lines", value: lineCount(work.files) },
        ],
        body: `${fileList(work.files)}\n\n${text.body}`,
      }
    },
    // A pull request from the branch means that the call took effect. With
    // none, the call runs again: it finds its own branch if it made one.
    reconcile: async (context) => repositoryOf(context).findPullRequest(),
    handler: async (text, context) => {
      const approval = context.approvedCall
      if (approval === undefined) {
        const { repository, work } = await prepare(text, context)
        return repository.openPullRequest(work, text, context.signal)
      }
      const repository = repositoryOf(context)
      refuseClosingKeywords(text)
      const commit = approval.fields.find(
        ({ label }) => label === COMMIT_FIELD
      )?.value
      const work =
        commit === undefined
          ? null
          : await repository.kept(approval.toolUseId, context.signal)
      if (work === null || work.head !== commit) {
        throw new ToolError(
          "The service could not find the workspace commit shown on the approval card. Call pr.open again so the owner can review the current commit."
        )
      }
      return repository.openPullRequest(work, text, context.signal)
    },
  })
}

export const prOpen = createPrOpenTool()
