// What Settings → Hub shows (sign-in spec 5.7 and 5.11, issue 11): the
// split of a pasted pairing link, and the state line of a paired hub.

import type { HubState } from "../../../desktop/contract"

/** The code in a typed value, as the sign-in page reads it. */
function codeOf(fragment: string): string {
  let decoded = fragment
  try {
    decoded = decodeURIComponent(fragment)
  } catch {
    // A broken escape: the hub refuses the code as it is.
  }
  return decoded.trim()
}

/** The path of the pairing link: `https://<hub>/pair#<code>`. */
const PAIR_LINK_PATH = /^\/pair\/?$/

/**
 * A pasted pairing link, `https://<hub>/pair#<code>`, split into the URL of
 * the hub and the code. The URL keeps only the origin: the code sits in the
 * fragment, and a fragment never goes to a server (spec rule 1), so it must
 * not land in the URL field, which the app sends to `GET /v1/info`. The main
 * process pairs with the origin of a hub too. Null for a value that is not
 * a pairing link with a code.
 */
export function splitPairLink(
  value: string,
): { url: string; code: string } | null {
  const text = value.trim()
  if (!/^https?:\/\//i.test(text)) return null
  let link: URL
  try {
    link = new URL(text)
  } catch {
    return null
  }
  if (!PAIR_LINK_PATH.test(link.pathname)) return null
  const code = codeOf(link.hash.slice(1))
  if (code === "") return null
  return { url: link.origin, code }
}

/** The state line of a paired hub, and whether "Pair again" shows. */
export type HubStatus = {
  line: string
  /** The line says what went wrong. */
  problem: boolean
  pairAgain: boolean
}

/** The words of each refusal code of the runner (issue 11, item 6). */
const REFUSAL_LINE = new Map<string, string>([
  ["version_hub", "Update the hub."],
  ["version_runner", "Update the runner."],
  ["hub_mismatch", "This server is not your hub. Pair again."],
  ["signin_required", "The hub removed this Mac. Pair again."],
  ["runner_mismatch", "This hub has another runner with this id. Pair again."],
])

/** These codes need an update, not a new pairing. */
const UPDATE_CODES = new Set(["version_hub", "version_runner"])

/** The origin of a URL, so a slash at the end makes no other hub. */
export function originOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return url
  }
}

export const HUB_REMOVED_MAC = "The hub removed this Mac. Pair again."

/**
 * The state of the device and of the runner, in one line. `listRefused`:
 * the thread list saw a 401 of the hub. A refused device wins over each
 * runner state, as both need a new pairing.
 */
export function hubStatus(
  hub: Extract<HubState, { state: "paired" }>,
  listRefused: boolean,
): HubStatus {
  if (hub.device === "refused" || listRefused) {
    return { line: HUB_REMOVED_MAC, problem: true, pairAgain: true }
  }
  const runner = hub.runner
  switch (runner.state) {
    case "refused":
      return {
        line:
          REFUSAL_LINE.get(runner.code) ??
          `The runner refused the hub (code ${runner.code}). Pair again.`,
        problem: true,
        pairAgain: !UPDATE_CODES.has(runner.code),
      }
    case "paired":
      if (originOf(runner.url) !== originOf(hub.url)) {
        return {
          line: "This Mac is paired. The runner is paired with another hub. Pair again.",
          problem: true,
          pairAgain: true,
        }
      }
      return runner.line
        ? {
            line: "This Mac is paired. The runner line is open.",
            problem: false,
            pairAgain: false,
          }
        : {
            line: "This Mac is paired. The runner line is closed.",
            problem: true,
            pairAgain: false,
          }
    case "none":
      return {
        line: "This Mac is paired. The runner is not paired. Pair again.",
        problem: true,
        pairAgain: true,
      }
    case "unreachable":
      return {
        line: "This Mac is paired. The runner does not answer.",
        problem: true,
        pairAgain: false,
      }
  }
}
