// The fixed provider list (thread screens spec 5.6 and 5.13): the Claude
// provider, its models, its modes and its default mode. Nothing on the wire
// lists them yet: `GET /v1/info` names no provider, and the option `model`
// of a runner thread lists only the current model (spec 5.14). Until the
// drivers spec closes that gap, the composer, the new thread page and the
// settings read this one list, and the fake source serves it in the option
// `model` of its `session` frame.

/** One model of a provider, by the id that the driver takes. */
export type ProviderModel = { id: string; label: string }

export type Provider = {
  /** The provider of `thread.create`. */
  id: string
  label: string
  /** The models, the default first. */
  models: readonly ProviderModel[]
  /** The permission modes that the driver takes, in the order of the pick. */
  modes: readonly string[]
  /**
   * The mode of a new thread with no mode set for its repository.
   * `thread.create` requires a mode, so the app names this one (spec 5.14).
   */
  defaultMode: string
}

/**
 * The Claude provider of the runner (runner spec 5.3). The models are the
 * four that the pinned Claude Code lists in `supportedModels()`. The modes
 * and the default mode are those of `claudeModes` in
 * `runner/drivers/claude/driver.ts`: the runner owns the default, so the app
 * names the same one. A runner test keeps the two in step.
 */
export const CLAUDE_PROVIDER: Provider = {
  id: "claude",
  label: "Claude",
  models: [
    { id: "claude-opus-5-5", label: "Opus 5.5" },
    { id: "claude-fable-5-2", label: "Fable 5.2" },
    { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
    { id: "claude-haiku-5-5", label: "Haiku 5.5" },
  ],
  modes: [
    "default",
    "acceptEdits",
    "plan",
    "auto",
    "dontAsk",
    "bypassPermissions",
  ],
  defaultMode: "auto",
}

/** The providers that the app knows. The runner has the Claude driver only. */
export const PROVIDERS: readonly Provider[] = [CLAUDE_PROVIDER]

/**
 * The names of the modes (spec 5.6): the mode selector of Claude desktop
 * names five of them. No source names `dontAsk`.
 */
const MODE_NAMES: Readonly<Record<string, string>> = {
  default: "Ask",
  acceptEdits: "Accept edits",
  plan: "Plan",
  auto: "Auto",
  bypassPermissions: "Bypass permissions",
  dontAsk: "Don't ask",
}

/** The name of a mode. A mode that the table does not know shows as is. */
export function modeName(mode: string): string {
  return MODE_NAMES[mode] ?? mode
}

// claude-opus-5-5 and claude-haiku-4-5-20251001. A dated id shows as its
// family, as the price table reads it.
const MODEL_ID = /^claude-([a-z]+)-(\d+(?:-\d{1,2})?)(?:-\d{8})?$/

/** The name of a model id for a menu: "Opus 5.5". Any other name stays. */
export function modelLabel(id: string): string {
  const match = MODEL_ID.exec(id)
  if (match === null) return id
  const [, family = "", version = ""] = match
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${version.replace("-", ".")}`
}

/**
 * The name of a model: the label of a provider list, and else the name that
 * `modelLabel` makes of its id. The empty id is the default model of the
 * driver: the runner sends `""` for a thread that names no model.
 */
export function modelLabelOf(id: string): string {
  if (id === "") return "Default"
  for (const provider of PROVIDERS) {
    const model = provider.models.find((m) => m.id === id)
    if (model !== undefined) return model.label
  }
  return modelLabel(id)
}
