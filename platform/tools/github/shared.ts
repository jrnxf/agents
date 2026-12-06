// Code that the tools of the GitHub and Cloudflare module share.

import { githubAppVariables, loadConfig } from "../../config"
import { createGitHubClient, type GitHubClient } from "../../github/app"

/**
 * What a GitHub read tool may do with the App: read, with a token that has one
 * read permission. The one App can also write, and an agent such as the event
 * watcher reads text from outside. So a read tool gets no call that makes an
 * object or gives out a token.
 */
export type GitHubReader = Pick<GitHubClient, "request">

/** What `github.repositories` may do with the App: list the repositories. */
export type GitHubLister = Pick<GitHubClient, "repositoryFacts">

let client: GitHubClient | null | undefined
let reader: GitHubReader | undefined
let lister: GitHubLister | undefined

// The client of the settings, or null when the App is not set up. The first
// call makes it, so the settings are read and the key is parsed one time.
function settingsClient(): GitHubClient | null {
  if (client === undefined) {
    const app = loadConfig(process.env).githubApp
    client = app ? createGitHubClient(app) : null
  }
  return client
}

/**
 * The reads of the GitHub App of the settings, or undefined when the App is not
 * set up. All default tools use them, because the token cache is inside.
 */
export function configClient(): GitHubReader | undefined {
  const found = settingsClient()
  // Not the client itself: a type does not hold a caller that casts.
  if (!reader && found) reader = { request: found.request }
  return reader
}

/** The repository list of the GitHub App of the settings, as `configClient`. */
export function configLister(): GitHubLister | undefined {
  const found = settingsClient()
  if (!lister && found) lister = { repositoryFacts: found.repositoryFacts }
  return lister
}

/**
 * The env variables that a GitHub tool requires. A tool with its own client
 * reads none of them.
 */
export function requiredBy(options: {
  client?: unknown
}): readonly string[] | undefined {
  return options.client ? undefined : githubAppVariables
}

// The terminal control codes: an escape sequence as a whole (a title or a link,
// a color or a cursor move, any other), then each control character but newline
// and tab.
const controlCodes =
  // oxlint-disable-next-line no-control-regex
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g

/** A log text as a person sees it, with no color, link or cursor codes. */
export function withoutControlCodes(text: string): string {
  return text.replace(controlCodes, "")
}

/**
 * The characters of one result, as the model gets it (M2 spec 6). A longer one
 * reaches the model as nothing.
 */
export const resultChars = 30_000

/**
 * The first `max` characters. A cut between the two halves of one character also
 * drops the first half.
 */
export function startOf(text: string, max: number): string {
  return text.slice(0, Math.max(0, max)).replace(/[\ud800-\udbff]$/, "")
}

/**
 * The last `max` characters. A cut between the two halves of one character also
 * drops the second half.
 */
export function endOf(text: string, max: number): string {
  if (text.length <= max) return text
  return text.slice(text.length - max).replace(/^[\udc00-\udfff]/, "")
}

/**
 * Cuts `text` until what `make` builds of it has a size of `room` at most. `keep`
 * keeps one side of the text, such as `startOf` or `endOf`. JSON makes some
 * characters of a text two characters or more. So a step drops half of the
 * excess, and never more than it must.
 */
export function cutToFit<T>(
  text: string,
  {
    keep,
    make,
    size,
    room = resultChars,
  }: {
    keep: (text: string, max: number) => string
    make: (part: string) => T
    size: (made: T) => number
    room?: number
  },
): T {
  for (;;) {
    const made = make(text)
    const over = size(made) - room
    if (over <= 0 || text === "") return made
    text = keep(text, text.length - Math.ceil(over / 2))
  }
}
