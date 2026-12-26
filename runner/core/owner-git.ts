// The owner's git commands (owner git spec 5.2 and 5.3): `git.commit`,
// `git.push` and `pr.create`. The commit is `ownerCommit`. The push and the
// pull request run the same path as the agent's `open` tool, so the safe
// flags, the default branch refusal, the base and the link to the thread
// stay one path. Each one gives null when it landed and a refusal
// otherwise, and never throws: a throw would stop the host.

import {
  REFUSAL,
  type Command,
  type Refusal,
  type ThreadPlace,
} from "@jrnxf/tiller/chat/protocol"

import { GithubError } from "../github/client"
import { ownerCommit } from "../github/commit"
import { GitError, HeadMoved, PUSH_LIMIT_MS } from "../github/git"
import {
  checkedPulls,
  openPullRequest,
  PrRefusal,
  pushPlace,
} from "../tools/pr"

import type { PullRequestAccess } from "../tools/tool"

/** The git commands of the owner that change the repository. */
export type OwnerGitCommand = Extract<
  Command,
  { type: "git.commit" | "git.push" | "pr.create" }
>

/**
 * The whole wait of one push or pull request of the owner: the fetch, the
 * push and the create each have their own limit inside it.
 */
const OWNER_PUSH_LIMIT_MS = 3 * PUSH_LIMIT_MS

/** The git commands of the owner for the thread, for `HostOptions.git`. */
export function ownerGit(
  thread: string,
  pulls: () => PullRequestAccess | null,
): (command: OwnerGitCommand, place: ThreadPlace) => Promise<Refusal | null> {
  return async (command, place) => {
    if (command.type === "git.commit") return ownerCommit(command, place)
    try {
      const signal = AbortSignal.timeout(OWNER_PUSH_LIMIT_MS)
      const request = {
        pulls: checkedPulls(pulls()),
        place,
        head: command.head,
        signal,
      }
      if (command.type === "git.push") {
        await pushPlace(request)
      } else {
        await openPullRequest({
          ...request,
          thread,
          title: command.title,
          body: command.body,
          draft: command.draft,
          linkLater: true,
        })
      }
      return null
    } catch (error) {
      return refusalOf(error)
    }
  }
}

/** The refusal of a failed push or pull request. */
function refusalOf(error: unknown): Refusal {
  if (error instanceof HeadMoved) {
    return { code: REFUSAL.headMoved, message: error.message }
  }
  if (
    error instanceof PrRefusal ||
    error instanceof GitError ||
    error instanceof GithubError
  ) {
    return { code: REFUSAL.gitFailed, message: error.message }
  }
  return {
    code: REFUSAL.gitFailed,
    message: "The push failed. Look at the changes again.",
  }
}
