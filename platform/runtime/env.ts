// The env of the claude child process (spec 5.11, criterion 18). The SDK
// replaces the child env with this value, so nothing passes that is not
// named here.

import { isAbsolute } from "node:path"

import type { Pool } from "../define"

export const configDirVariable = "CLAUDE_CONFIG_DIR"

export const credentialVariables = {
  plan: "CLAUDE_CODE_OAUTH_TOKEN",
  api: "ANTHROPIC_API_KEY",
} as const satisfies Record<Pool, string>

export type CredentialVariable = (typeof credentialVariables)[Pool]

// What the child needs from the host, and nothing that configures Claude:
// PATH to start, HOME and the user names for its own files, the locale and
// time zone for dates, the temp dir, and the proxy and CA settings that a
// host can need for outbound HTTPS.
const allowlist = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TMPDIR",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
] as const

const claudePattern = /^(claude|anthropic)/i

// The message names the variable and never holds a value.
export class MissingCredentialError extends Error {
  readonly pool: Pool
  readonly variable: CredentialVariable

  constructor(pool: Pool, variable: CredentialVariable) {
    super(
      `The ${pool} pool needs ${variable}, and the service has no value for it. Set ${variable} in the environment of the service.`,
    )
    this.name = "MissingCredentialError"
    this.pool = pool
    this.variable = variable
  }
}

export type Credentials = { planToken?: string; apiKey?: string }

export type ChildEnvInput = {
  pool: Pool
  /** From the config, which parsed them from the env of the service. */
  credentials: Credentials
  /** The config dir of the service. It must be absolute. */
  configDir: string
  /** The env of the service, for the allowlisted names. */
  source: Record<string, string | undefined>
}

export function buildChildEnv(input: ChildEnvInput): Record<string, string> {
  const { pool, credentials, configDir, source } = input
  if (!isAbsolute(configDir)) {
    throw new Error("The config dir of the child must be an absolute path.")
  }
  const variable = credentialVariables[pool]
  const credential =
    pool === "plan" ? credentials.planToken : credentials.apiKey
  if (credential === undefined || credential === "") {
    throw new MissingCredentialError(pool, variable)
  }

  const env: Record<string, string> = {}
  for (const name of allowlist) {
    // A guard for a later edit of the list: it must never let a Claude
    // variable through.
    if (claudePattern.test(name)) continue
    const value = source[name]
    if (value !== undefined) env[name] = value
  }
  env[variable] = credential
  env[configDirVariable] = configDir
  return env
}
