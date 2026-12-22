// The thread token stays out of each log line, event, stored row and error
// text (tools for threads spec, rule 3). The Codex and the ACP drivers put
// the token in the MCP config of their agent, and an agent can echo its
// config, so each value that a driver gives the runner goes through one of
// these first. The Claude driver has the same scrub of its own.

import type { DriverSink, ToolServerAccess } from "../queue/types"

const mark = "[redacted]"

/**
 * Removes the token of the thread from a text, and each other live token
 * that the registry knows. With no access, the text stays.
 */
export function tokenRedactor(
  access: ToolServerAccess | undefined,
): (text: string) => string {
  if (access === undefined || access.token === "") return (text) => text
  const { token, redact } = access
  return (text) => {
    const own = text.replaceAll(token, mark)
    return redact?.(own) ?? own
  }
}

/**
 * A sink that removes the tokens from each value before the runner gets
 * it. A token is base64url, so a replace inside JSON keeps the JSON valid.
 */
export function redactedSink(
  sink: DriverSink,
  redact: (text: string) => string,
): DriverSink {
  function clean<T>(value: T): T {
    const json = JSON.stringify(value)
    if (json === undefined) return value
    const safe = redact(json)
    return safe === json ? value : (JSON.parse(safe) as T)
  }
  return {
    event: (turn, event) => sink.event(turn, clean(event)),
    live: (turn, delta) => sink.live(turn, clean(delta)),
    ended: (turn, outcome) => sink.ended(turn, clean(outcome)),
    approval: (turn, request) => sink.approval(turn, clean(request)),
    question: (turn, request) => sink.question(turn, clean(request)),
    saved: (data) => sink.saved(clean(data)),
    process: (turn, pid) => sink.process(turn, pid),
    exited: (turn, pid, end) => sink.exited(turn, pid, end),
  }
}
