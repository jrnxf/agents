// Scrubs recorded SDK messages before they go into the repository (risk U4).
// The repository will be public, so a recording keeps the shapes and the
// numbers of the real stream, and loses every id, path and address that could
// point to a machine or an account.

import { realpathSync } from "node:fs"
import { homedir, tmpdir, userInfo } from "node:os"

export type PathRule = { real: string; invented: string }

const uuidPattern =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const inventedUuidPattern = /^00000000-0000-4000-8000-\d{12}$/
const emailPattern = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g

// Anthropic ids: tool use, server tool use, message and request.
const prefixedIds = [
  { prefix: "srvtoolu_", label: "server tool id" },
  { prefix: "toolu_", label: "tool id" },
  { prefix: "msg_", label: "message id" },
  { prefix: "req_", label: "request id" },
] as const

// Real ids have 12 or more letters and digits after the prefix. The length
// keeps names such as the capability "msg_lifecycle_v1" out. The lookbehind
// keeps "toolu_" from matching inside "srvtoolu_".
function prefixedPattern(prefix: string): RegExp {
  return new RegExp(
    `(?<![A-Za-z0-9])${prefix}(?!fixture_)[A-Za-z0-9]{12,}`,
    "g",
  )
}

/** The folder name that the CLI makes from a path. */
export function encodePath(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, "-")
}

export function inventedUuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
}

/**
 * The tool server of the runner listens on 127.0.0.1 at a port that the
 * system picks, and each thread has a bearer token (tools for threads spec,
 * sections 5.2 and 5.3). A recording keeps the shape with port 9 and this
 * token.
 */
export const INVENTED_PORT = 9
export const INVENTED_TOKEN = "fixture-thread-token"
const localPortPattern =
  /\b(http:\/\/127\.0\.0\.1):\d+(?=\/mcp\/(?:thread|pr)\b)/g
const bearerPattern = /\bBearer [A-Za-z0-9_~-]{43}(?![A-Za-z0-9_~-])/

export function scrubTokens(text: string, tokens: readonly string[]): string {
  for (const token of tokens) {
    if (token.length > 0) text = text.replaceAll(token, INVENTED_TOKEN)
  }
  return text
}

function invented(prefix: string, n: number): string {
  return `${prefix}fixture_${String(n).padStart(2, "0")}`
}

// Generic forms of local paths, for paths that the given rules do not name.
// The SDK also writes a path as a folder name with "-" for "/".
const genericPaths: Array<[RegExp, string]> = [
  [
    /(?:\/private)?\/var\/folders\/[^/"\\\s]+\/[^/"\\\s]+(?:\/T\b)?/g,
    "/home/user/tmp",
  ],
  [/\/private\/tmp\b/g, "/home/user/tmp"],
  // The runtime folder of a Linux user, which holds the user id. The CLI
  // puts its messaging socket there.
  [/\/run\/user\/\d+/g, "/home/user/tmp"],
  [/(?<![A-Za-z0-9_.-])\/tmp\//g, "/home/user/tmp/"],
  // Claude Code includes the local user id in each task output path.
  [/\/tmp\/claude-\d+\//g, "/tmp/claude-1000/"],
  [/\/Users\/[^/"\\\s]+/g, "/home/user"],
  [/\/home\/(?!user\b)[^/"\\\s]+/g, "/home/user"],
  [/-private-var-folders-[A-Za-z0-9._-]*/g, "-home-user-tmp"],
  [/-Users-[A-Za-z0-9._]+/g, "-home-user"],
]

// system:init lists the skills, commands, agents and plugins that the child
// found on the machine, also with settingSources: []. They name the personal
// setup, so the recording keeps only the shape.
const initLists: Record<string, unknown> = {
  slash_commands: ["example-skill", "compact"],
  terminal_slash_commands: ["compact"],
  skills: ["example-skill"],
  agents: ["general-purpose"],
  plugins: [
    {
      name: "example-plugin",
      path: "builtin",
      source: "example-plugin@builtin",
    },
  ],
}

function redactInit(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return value
  }
  const record = value as Record<string, unknown>
  if (record.type !== "system" || record.subtype !== "init") return value
  const out = { ...record }
  for (const [key, list] of Object.entries(initLists)) {
    if (Array.isArray(out[key])) out[key] = list
  }
  return out
}

const emailKey = /email/i
const accountKey = /^(?:account|organi[sz]ation|org)(?:_?(?:id|uuid))?$/i

function redactFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactFields)
  if (value === null || typeof value !== "object") return value
  const out: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(value)) {
    if (typeof field === "string" && key === "signature") {
      // Thinking signatures are opaque blobs from the API.
      out[key] = "fixture-signature"
    } else if (typeof field === "string" && emailKey.test(key)) {
      out[key] = "user@example.com"
    } else if (typeof field === "string" && accountKey.test(key)) {
      out[key] = "redacted"
    } else if (typeof field === "string" && key === "credential_expires_at") {
      // The expiry of the login token of the machine.
      out[key] = "2026-12-31T00:00:00.000Z"
    } else {
      out[key] = redactFields(field)
    }
  }
  return out
}

/**
 * Returns a function that scrubs one value. The function keeps one map from
 * real to invented ids for its whole life, so streams that belong together
 * (a defer and its resume) keep their links.
 */
export function createScrubber(options: {
  paths: readonly PathRule[]
  /** The facts of this machine. The default reads them. */
  local?: LocalFacts
  /** Thread tokens of the run, each replaced by `INVENTED_TOKEN`. */
  tokens?: readonly string[]
}): (value: unknown) => unknown {
  const uuids = new Map<string, string>()
  const ids = new Map<string, Map<string, string>>()
  // The CLI names the folder of a session after the whole path, with "-" for
  // every character that is not a letter or a digit. A name with a "-" in
  // it cannot be found by a pattern, so the encoded forms come from the
  // facts of the machine.
  const local = options.local ?? localFacts()
  const rules = [
    ...options.paths,
    { real: encodePath(local.home), invented: "-home-user" },
    { real: encodePath(local.temp), invented: "-home-user-tmp" },
  ]
    .filter((rule) => rule.real.length > 1)
    .toSorted((a, b) => b.real.length - a.real.length)

  const mapUuid = (real: string): string => {
    if (inventedUuidPattern.test(real)) return real
    const key = real.toLowerCase()
    let value = uuids.get(key)
    if (!value) {
      value = inventedUuid(uuids.size + 1)
      uuids.set(key, value)
    }
    return value
  }

  const mapId = (prefix: string, real: string): string => {
    let map = ids.get(prefix)
    if (!map) {
      map = new Map()
      ids.set(prefix, map)
    }
    let value = map.get(real)
    if (!value) {
      value = invented(prefix, map.size + 1)
      map.set(real, value)
    }
    return value
  }

  return (value) => {
    // Scan the whole JSON text, so that an id or a path inside a string (a
    // tool result that holds JSON, a model reply) is also replaced.
    let text = JSON.stringify(redactFields(redactInit(value)))
    text = scrubTokens(text, options.tokens ?? [])
    text = text.replace(localPortPattern, `$1:${INVENTED_PORT}`)
    for (const rule of rules) text = text.split(rule.real).join(rule.invented)
    for (const [pattern, replacement] of genericPaths) {
      text = text.replace(pattern, replacement)
    }
    text = text.replace(emailPattern, (match) =>
      match.toLowerCase().endsWith("@example.com") ? match : "user@example.com",
    )
    text = text.replace(uuidPattern, mapUuid)
    for (const { prefix } of prefixedIds) {
      text = text.replace(prefixedPattern(prefix), (match) =>
        mapId(prefix, match),
      )
    }
    return JSON.parse(text)
  }
}

export type LocalFacts = { home: string; temp: string; username: string }

function realTemp(): string {
  try {
    return realpathSync(tmpdir())
  } catch {
    return tmpdir()
  }
}

// A short folder such as /tmp on Linux must not match inside an invented
// path such as /home/user/tmp, so the folder counts only as whole path parts.
function holdsPathPart(text: string, folder: string): boolean {
  const escaped = folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`(?<![A-Za-z0-9_.])${escaped}(?![A-Za-z0-9_.])`).test(text)
}

export function localFacts(): LocalFacts {
  return { home: homedir(), temp: realTemp(), username: userInfo().username }
}

/**
 * Lists what in a recorded text is not safe to publish. An empty list means
 * the text holds only invented ids, no local path and no real address.
 */
export function findLeaks(
  text: string,
  local: LocalFacts = localFacts(),
  /** The thread tokens of the run. */
  tokens: readonly string[] = [],
): string[] {
  const leaks: string[] = []
  for (const token of tokens) {
    if (token.length > 0 && text.includes(token)) {
      leaks.push("secret: holds a thread token")
    }
  }
  if (bearerPattern.test(text)) leaks.push("secret: holds a bearer token")
  if (
    text
      .match(localPortPattern)
      ?.some((url) => !url.endsWith(`:${INVENTED_PORT}`))
  ) {
    leaks.push("address: holds the local port of a real run")
  }
  const pathPatterns: RegExp[] = [
    /\/Users\//,
    /\/private\//,
    /\/var\/folders\//,
    /\/run\/user\/\d/,
    /\/home\/(?!user\b)/,
    /-Users-/,
    /-private-var-/,
    /(?<![A-Za-z0-9_.-])\/tmp\//,
    /[A-Za-z]:\\\\Users\\\\/,
  ]
  for (const pattern of pathPatterns) {
    if (pattern.test(text)) leaks.push(`path: matches ${pattern}`)
  }
  for (const literal of [local.home, local.temp]) {
    if (literal.length > 1 && holdsPathPart(text, literal)) {
      leaks.push(`path: holds a local folder of this machine`)
    }
  }
  for (const literal of [local.home, local.temp]) {
    const encoded = encodePath(literal)
    if (encoded.length > 1 && holdsPathPart(text, encoded)) {
      leaks.push(
        "path: holds the encoded form of a local folder of this machine",
      )
    }
  }
  // The user name counts only as a path part, so that a common word in a
  // model reply is not a false alarm.
  for (const form of [`/${local.username}/`, `-${local.username}-`]) {
    if (text.includes(form)) leaks.push(`path: holds the local user name`)
  }
  for (const match of text.match(emailPattern) ?? []) {
    if (!match.toLowerCase().endsWith("@example.com")) {
      leaks.push(`email: ${match.slice(0, 3)}...`)
    }
  }
  for (const match of text.match(uuidPattern) ?? []) {
    if (!inventedUuidPattern.test(match)) {
      leaks.push(`uuid: ${match.slice(0, 8)}... is not invented`)
    }
  }
  for (const { prefix, label } of prefixedIds) {
    for (const match of text.match(prefixedPattern(prefix)) ?? []) {
      leaks.push(
        `${label}: ${match.slice(0, prefix.length + 4)}... is not invented`,
      )
    }
  }
  if (/sk-ant-/.test(text)) leaks.push("secret: holds an API key prefix")
  return leaks
}
