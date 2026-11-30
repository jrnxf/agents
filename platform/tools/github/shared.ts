// Code that the tools of the GitHub and Cloudflare module share.

import { loadConfig } from "../../config"
import { createGitHubClient, type GitHubClient } from "../../github/app"

let client: GitHubClient | undefined

/**
 * The client of the GitHub App of the settings, or undefined when the App is not
 * set up. All default tools use it, because its token cache is inside. The first
 * call makes it, so the settings are read and the key is parsed one time.
 */
export function configClient(): GitHubClient | undefined {
  if (!client) {
    const app = loadConfig(process.env).githubApp
    client = app && createGitHubClient(app)
  }
  return client
}

// The terminal control codes: an escape sequence as a whole (a title or a link,
// a color or a cursor move, any other), then each control character but newline
// and tab.
const controlCodes =
  // eslint-disable-next-line no-control-regex
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g

/** A log text as a person sees it, with no color, link or cursor codes. */
export function withoutControlCodes(text: string): string {
  return text.replace(controlCodes, "")
}
