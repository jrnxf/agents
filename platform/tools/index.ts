// The built-in tools of the platform (spec 6). An agent file imports them
// from here: `import { fetchPage, kv } from "@/platform/tools"`.

import { createCheckTools, githubChecks } from "./github/checks"
import {
  createDiffTool,
  createJobLogTool,
  githubContent,
  type GitHubContentToolOptions,
} from "./github/content"

export { createGuardedFetch, isBlockedAddress } from "./address-guard"
export { cloudflare } from "./cloudflare"
export { createFetchTool, fetchLimits, fetchPage } from "./fetch"
export { kv, kvLimits, memoryStore } from "./kv"

/** The GitHub tools. They share one client, so also its tokens. */
export const github = { ...githubChecks, ...githubContent }

export type GitHubTools = typeof github

/** The GitHub tools with another client, as a test needs them. */
export function createGitHubTools(
  options: GitHubContentToolOptions = {}
): GitHubTools {
  return {
    ...createCheckTools(options),
    jobLog: createJobLogTool(options),
    diff: createDiffTool(options),
  }
}
