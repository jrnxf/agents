// The slash rule (interactive session spec 5.4). `claude` runs a user message
// that starts with `/name` as the command or the skill `name`, before any
// model call, so no hook of the service sees it. A skill of the repository is
// what the owner may call that way. Every other leading `/` gets one space
// before it, so `/clear` and `/compact` reach the model as plain text and the
// run keeps its session (spike 2).

import type { Agent, PromptContext } from "../define"

/**
 * The built-in commands and the bundled skills of the pinned `claude`
 * (2.1.332): the `slash_commands` and the `skills` of its init frame in a
 * folder with no skill. A skill of a repository with one of these names is
 * left out of the list, as no spike showed which one `claude` runs. Spec 5.4
 * asks for a live test that compares this list with the init frame, so that
 * an update of `claude` that adds a name fails before a release. That test
 * needs the fake model API of the Send now task, and it is not written yet.
 */
export const builtinCommands: ReadonlySet<string> = new Set([
  "__remote-workflow",
  "agents",
  "auto-mode-setup",
  "autocompact",
  "batch",
  "claude-api",
  "clear",
  "code-review",
  "color",
  "compact",
  "config",
  "context",
  "dataviz",
  "debug",
  "deep-research",
  "doctor",
  "effort",
  "fast",
  "fewer-permission-prompts",
  "focus",
  "goal",
  "heapdump",
  "init",
  "insights",
  "list-agents",
  "loop",
  "mcp",
  "model",
  "output-style",
  "plugin-authoring",
  "recap",
  "reload-plugins",
  "reload-skills",
  "rename",
  "run",
  "run-skill-generator",
  "security-review",
  "simplify",
  "team-onboarding",
  "update-config",
  "usage",
  "verify",
  "workflow-authoring",
  "workflow-launch-exec",
])

/**
 * The text that `claude` gets for a message of the owner. A text that starts
 * with `/name`, where `name` is in `skills`, stays as it is. A text whose
 * first character that is not white space is any other `/` gets one space
 * before it, in place of its leading white space. Every other text stays as
 * it is. A second call on the result changes nothing.
 */
export function slashRule(text: string, skills: ReadonlySet<string>): string {
  const trimmed = text.trimStart()
  if (!trimmed.startsWith("/")) return text
  if (text === trimmed) {
    const name = /^\/(\S*)/.exec(text)?.[1] ?? ""
    if (skills.has(name) && !builtinCommands.has(name)) return text
  }
  return ` ${trimmed}`
}

/**
 * The input that the first message of a run gets. The rule applies only when
 * the agent puts the input at the start of its prompt, because only the start
 * of a message can call a command. An input in the middle of a prompt, or a
 * prompt that starts with its own `/`, stays as it is.
 */
export function escapedInput(
  agent: Pick<Agent, "prompt">,
  context: PromptContext & { input: string },
  skills: ReadonlySet<string>
): string {
  const escaped = slashRule(context.input, skills)
  if (escaped === context.input) return context.input
  try {
    const message = agent.prompt(context)
    if (slashRule(message, skills) === message) return context.input
    const fixed = agent.prompt({ ...context, input: escaped })
    return slashRule(fixed, skills) === fixed ? escaped : context.input
  } catch {
    // The runner calls the prompt again, and fails the run with its error.
    return context.input
  }
}
