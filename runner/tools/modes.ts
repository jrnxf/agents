// The rank of a permission mode (tools for threads spec, rule 5). Each
// driver ranks its own modes (`DriverModes.ranks`), so no rule here names a
// mode of one provider.

import type { DriverModes } from "../queue/types"

/**
 * The rank of a mode in its driver, from 0 for the narrowest. A mode that the
 * driver does not rank (the empty mode too) counts as the widest, as the
 * owner picked.
 */
export function modeRank(modes: DriverModes | null, mode: string): number {
  if (modes === null || !Object.hasOwn(modes.ranks, mode)) {
    return Number.POSITIVE_INFINITY
  }
  return modes.ranks[mode] ?? Number.POSITIVE_INFINITY
}

/**
 * True when a thread in this mode may run a tool that changes something.
 * Only the narrowest mode (rank 0) refuses it.
 */
export function mayChange(modes: DriverModes | null, mode: string): boolean {
  return modeRank(modes, mode) > 0
}
