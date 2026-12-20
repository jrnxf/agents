// What the model pick screens show (model pick spec 10): the count line of an
// approval card, the changed picks of an approval, and the retry menu of a
// ticket. Pure, so the components only draw what these return.
import { modelLabel } from "@jrnxf/agents/chat/client"

import type { Effort } from "@platform/http/api-types"

export type ModelEffort = { model: string; effort: Effort }

/** "Opus" for claude-opus-5-5. Any other name stays. */
export function shortModel(id: string): string {
  return modelLabel(id).split(" ")[0] ?? id
}

export const samePick = (a: ModelEffort, b: ModelEffort): boolean =>
  a.model === b.model && a.effort === b.effort

/**
 * The footer of an approval card: "2 on Sonnet, 2 on Opus", the weakest
 * model first. A model that the agent no longer lists goes last. Null when
 * no ticket has a pick.
 */
export function pickCountLine(
  models: readonly string[],
  picks: readonly ModelEffort[],
): string | null {
  const counts = new Map<string, number>()
  for (const pick of picks) {
    counts.set(pick.model, (counts.get(pick.model) ?? 0) + 1)
  }
  if (counts.size === 0) return null
  const rank = (model: string) => {
    const index = models.indexOf(model)
    return index === -1 ? models.length : index
  }
  return [...counts]
    .toSorted(([a], [b]) => rank(a) - rank(b))
    .map(([model, count]) => `${count} on ${shortModel(model)}`)
    .join(", ")
}

/**
 * The picks that an approval sends: only the kept tickets whose pick the
 * owner changed from the pinned one.
 */
export function changedPicks(
  pinned: ReadonlyMap<number, ModelEffort>,
  chosen: ReadonlyMap<number, ModelEffort>,
  kept: readonly number[],
): Record<string, ModelEffort> | null {
  const changed: Record<string, ModelEffort> = {}
  for (const n of kept) {
    const pin = pinned.get(n)
    const pick = chosen.get(n)
    if (pin === undefined || pick === undefined || samePick(pin, pick)) continue
    changed[String(n)] = pick
  }
  return Object.keys(changed).length === 0 ? null : changed
}

export type RetryChoice = ModelEffort & {
  note: "as attempt" | "one step up" | null
}

/**
 * The menu of a ticket retry, from the weakest to the strongest: each
 * allowed model at the effort of the failed attempt and one effort up. The
 * failed attempt and the step-up are always in it, and carry their note.
 */
export function retryChoices(
  models: readonly string[],
  efforts: readonly Effort[],
  failed: ModelEffort | null,
  stepUp: ModelEffort | null,
): RetryChoice[] {
  const base = failed?.effort ?? stepUp?.effort ?? "medium"
  const at = efforts.indexOf(base)
  const levels = efforts.filter((_, i) => at === -1 || i === at || i === at + 1)
  const choices: ModelEffort[] = models.flatMap((model) =>
    levels.map((effort) => ({ model, effort })),
  )
  for (const extra of [failed, stepUp]) {
    if (extra !== null && !choices.some((c) => samePick(c, extra))) {
      choices.push(extra)
    }
  }
  const order = (c: ModelEffort) => {
    const m = models.indexOf(c.model)
    return (m === -1 ? models.length : m) * 10 + efforts.indexOf(c.effort)
  }
  return choices
    .toSorted((a, b) => order(a) - order(b))
    .map((c) => ({
      ...c,
      // At max on the strongest model the step-up is the failed pick, so
      // it is no step up.
      note:
        failed !== null && samePick(c, failed)
          ? "as attempt"
          : stepUp !== null && samePick(c, stepUp)
            ? "one step up"
            : null,
    }))
}
