// The faces of the model and effort pickers of the new thread composer: what
// each button shows. The pickers draw them, and the skeleton of the new
// thread page draws the same faces, so the swap moves nothing.
import { modelLabel } from "@jrnxf/tiller/chat/client"

import { AUTO } from "@/lib/thread-defaults"

import type { ApiModelPick, Effort } from "@platform/http/api-types"

export const effortName = (effort: Effort) =>
  `${effort.charAt(0).toUpperCase()}${effort.slice(1)}`

/**
 * The text of the model picker: the model, or with Auto the model that the
 * router picked, else "Auto". `pick` is the pick of the router once it
 * answers with a model of its own.
 */
export function modelShown(value: string, pick: ApiModelPick | null): string {
  if (value !== AUTO) return modelLabel(value)
  return pick === null ? "Auto" : modelLabel(pick.model)
}

/**
 * The face of the effort picker: a menu, or with Auto a fixed label, as the
 * router picks the effort too. Null: the agent has no effort to pick.
 */
export type EffortFace = { fixed: boolean; label: string }

export function effortShown(
  efforts: readonly Effort[],
  value: Effort | null,
  auto: boolean,
  routed: ApiModelPick | null,
): EffortFace | null {
  if (efforts.length === 0) return null
  if (auto) {
    return {
      fixed: true,
      label:
        routed !== null && !routed.fallback
          ? effortName(routed.effort)
          : "Auto",
    }
  }
  return { fixed: false, label: value === null ? "Default" : effortName(value) }
}
