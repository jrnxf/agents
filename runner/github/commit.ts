// The owner commit (owner git spec 5.2, issue 02): the runner commits the
// ticked paths of a place with the owner's name, and runs no program of the
// folder.
//
// - SAFE_CONFIG stops each hook: `--no-verify` stops only `pre-commit` and
//   `commit-msg`. `--no-gpg-sign` stops a signing program of the config.
// - The name and email come from the global, then the system config, never
//   from the repo's config, which an agent can write. They go in the
//   environment keys, which win over an `author.name` of the repo.
// - `GIT_LITERAL_PATHSPECS=1` makes each path a plain name, so a ticked
//   `[id].tsx` is not a glob.
// - A path whose filter runs a `clean` or `process` command is refused, and
//   the `noFilters` keys turn off each driver for the calls that remain.
//
// The known limit: an agent process can still move `HEAD` between the head
// check and the commit, and add a filter driver between the filter check and
// the commit (as in the reads of changes.ts).
import {
  PLACE_FILES_CAP,
  REFUSAL,
  type Command,
  type Refusal,
  type ThreadPlace,
} from "@jrnxf/agents/chat/protocol"

import {
  CHANGES_LIMIT_MS,
  filteredPaths,
  locate,
  noFilters,
  ownBranch,
  refsOf,
} from "../thread/changes"
import { git, GitError } from "./git"

/** A refusal of a failed git step, with the sentence for the owner. */
function failed(message: string): Refusal {
  return { code: REFUSAL.gitFailed, message }
}

/**
 * Why a ticked path cannot go to git, or null. A path comes from the top of
 * the work tree, as the changes list it: never absolute, never an option,
 * and with no `..`, `.` or empty part.
 */
function pathProblem(path: string): string | null {
  const outside = path.startsWith("/") || path.includes("\0")
  const parts = path.split("/")
  if (
    outside ||
    path.startsWith("-") ||
    parts.some((part) => part === "" || part === "." || part === "..")
  ) {
    return `A ticked path is outside the work tree: ${path}.`
  }
  return null
}

/** The first value of a key in the global, then the system config. */
async function ownerValue(folder: string, key: string): Promise<string | null> {
  for (const scope of ["--global", "--system"]) {
    const found = await git(folder, [
      "config",
      scope,
      "--includes",
      "--get",
      key,
    ])
    const value = found.out.trim()
    if (found.code === 0 && value !== "") return value
  }
  return null
}

/**
 * Makes an owner commit of the ticked paths of the place. It gives null when
 * the commit landed, and a refusal otherwise. It never throws: a throw would
 * stop the host.
 */
export async function ownerCommit(
  command: Extract<Command, { type: "git.commit" }>,
  place: ThreadPlace,
): Promise<Refusal | null> {
  try {
    return await commit(command, place)
  } catch (error) {
    return failed(
      error instanceof GitError
        ? error.message
        : "The owner commit failed. Look at the changes again.",
    )
  }
}

async function commit(
  command: Extract<Command, { type: "git.commit" }>,
  place: ThreadPlace,
): Promise<Refusal | null> {
  const { folder } = place
  if (folder === undefined) return failed("This thread has no folder.")
  const paths = [...new Set(command.paths)]
  for (const path of paths) {
    const problem = pathProblem(path)
    if (problem !== null) return failed(problem)
  }
  if (paths.length > PLACE_FILES_CAP) {
    return failed(`Tick at most ${PLACE_FILES_CAP} files.`)
  }

  const signal = AbortSignal.timeout(CHANGES_LIMIT_MS)
  const tree = await locate(folder, signal)
  if (tree === null) {
    return failed("The folder of this thread is in no git work tree.")
  }
  const { top } = tree
  const head = await git(top, ["rev-parse", "-q", "--verify", "HEAD^{commit}"])
  if (head.code !== 0 || head.out.trim() !== command.head) {
    return {
      code: REFUSAL.headMoved,
      message: "The branch moved since you looked. Look at the changes again.",
    }
  }
  const { base, current } = await refsOf(top, signal)
  if (!ownBranch(base, current)) {
    return {
      code: REFUSAL.headMoved,
      message:
        "HEAD is on the base branch or detached, so the runner does not commit here.",
    }
  }
  const { config, drivers } = await noFilters(top, signal)
  const [filtered] = await filteredPaths(top, paths, drivers, signal)
  if (filtered !== undefined) {
    return {
      code: REFUSAL.cleanFilter,
      message: `${filtered} uses a git filter. Commit it from a terminal.`,
    }
  }

  const name = await ownerValue(top, "user.name")
  const email = await ownerValue(top, "user.email")
  if (name === null || email === null) {
    return failed(
      "Set user.name and user.email in your global git config, then commit again.",
    )
  }

  const env = {
    ...config,
    GIT_LITERAL_PATHSPECS: "1",
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
  }
  const others = await git(
    top,
    ["ls-files", "-z", "--others", "--exclude-standard", "--", ...paths],
    { env },
  )
  if (others.code !== 0) return failed("git ls-files failed.")
  const fresh = others.out.split("\0").filter((path) => path !== "")
  if (fresh.length > 0) {
    const added = await git(top, ["add", "-N", "--", ...fresh], { env })
    if (added.code !== 0) return failed("git add failed.")
  }
  const done = await git(
    top,
    [
      "commit",
      "--only",
      "--no-verify",
      "--no-gpg-sign",
      "-F",
      "-",
      "--",
      ...paths,
    ],
    { env, input: command.message },
  )
  if (done.code === 0) return null
  // Take back the `-N` rows, so the new files are untracked again.
  if (fresh.length > 0) {
    await git(top, ["reset", "-q", "--", ...fresh], { env })
  }
  const line = done.err.split("\n").find((text) => text.trim() !== "")
  return failed(
    line === undefined
      ? "git commit failed."
      : `git commit failed: ${line.trim()}`,
  )
}
