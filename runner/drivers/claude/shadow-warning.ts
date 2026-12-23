// The SDK warns (CLAUDE_SDK_CAN_USE_TOOL_SHADOWED) at each query() whose
// `allowedTools` holds a bare name, because canUseTool never sees that tool.
// The runner pre-approves its own three tool servers on purpose (tools for
// threads spec, section 5.4). Each tool that changes something checks the
// mode of the thread itself: the narrowest mode refuses it, and a tool that
// needs approval (pr.merge, a send to a wider mode) asks the owner through
// the runner in every other mode. A `dontAsk` thread runs only pre-approved
// tools, so the names must stay in `allowedTools`.
//
// The SDK (0.3.332) has no switch for this warning. So this drops it only
// when its list is exactly these names. Any other shadowed name, or a
// message in a form this does not know, still warns.

/** The tools that `allowedTools` pre-approves when the tool server runs. */
export const THREAD_TOOL_RULES: readonly string[] = [
  "mcp__thread__*",
  "mcp__pr__*",
  "mcp__chat__*",
]

const CODE = "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED"
const START = "canUseTool will not be invoked for: "
const END = ". Bare allowedTools entries"

/** True for the warning that names exactly the pre-approved tool servers. */
export function isExpectedShadow(warning: unknown, code: unknown): boolean {
  if (code !== CODE) return false
  const text = warning instanceof Error ? warning.message : warning
  if (typeof text !== "string" || !text.startsWith(START)) return false
  const end = text.indexOf(END)
  if (end === -1) return false
  const names = text.slice(START.length, end).split(", ")
  return (
    names.length === THREAD_TOOL_RULES.length &&
    THREAD_TOOL_RULES.every((name) => names.includes(name))
  )
}

/** The code of a warning, from either call form of `process.emitWarning`. */
function codeOf(args: unknown[]): unknown {
  const [second, third] = args
  if (typeof second === "object" && second !== null && "code" in second)
    return second.code
  return third
}

let quiet = false

/** Drops the expected warning for the rest of the process. Idempotent. */
export function quietExpectedShadow(): void {
  if (quiet) return
  quiet = true
  const emit = process.emitWarning.bind(process)
  const filtered = (warning: string | Error, ...rest: unknown[]): void => {
    if (isExpectedShadow(warning, codeOf(rest))) return
    // oxlint-disable-next-line typescript/no-unsafe-argument -- the rest goes back to the overloads of emitWarning unchanged
    Reflect.apply(emit, process, [warning, ...rest])
  }
  process.emitWarning = filtered as typeof process.emitWarning
}
