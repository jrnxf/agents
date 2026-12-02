// The mail settings of the service, for an agent tool that sends mail. A tool
// reads them through these functions, so it does not parse the environment
// itself.

import { loadConfig, type Env } from "../config"

export type MailConfig = {
  host: string
  port: number
  user: string
  password: string
  /** The sender. Plain `a@b` or `Name <a@b>`. */
  from: string
  /** The one address that gets every mail. */
  to: string
}

/**
 * The SMTP settings from the environment, or undefined when they are not set.
 * It throws a ConfigError when the environment of the service is not valid.
 */
export function mailConfig(env: Env = process.env): MailConfig | undefined {
  return loadConfig(env).mail
}

/** PUBLIC_ORIGIN from the environment, for a link to a run in a mail. */
export function publicOrigin(env: Env = process.env): string {
  return loadConfig(env).publicOrigin
}
