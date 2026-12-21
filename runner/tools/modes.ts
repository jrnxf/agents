// The rank of a permission mode (tools for threads spec, rule 5). Each
// driver ranks its own modes (`DriverModes.ranks`), so no rule here names a
// mode of one provider.
//
// A mode that the driver does not rank (the empty mode too) is a mode whose
// reach the runner cannot know: Claude Code with no mode runs the mode of its
// settings. So it counts as the widest where it is the mode of a target, and
// as the narrowest where it is the mode of a caller. Each side then errs on
// the safe side: no tool widens a mode through an unranked one.

import type { DriverModes } from "../queue/types"

function ranked(modes: DriverModes | null, mode: string): number | null {
  if (modes === null || !Object.hasOwn(modes.ranks, mode)) return null
  return modes.ranks[mode] ?? null
}

/**
 * The rank of the mode of a target (a thread that gets work), from 0 for
 * the narrowest. An unranked mode counts as the widest.
 */
export function modeRank(modes: DriverModes | null, mode: string): number {
  return ranked(modes, mode) ?? Number.POSITIVE_INFINITY
}

/**
 * The rank of the mode of a caller (a thread whose tool call acts). An
 * unranked mode counts as the narrowest, so it widens nothing and changes
 * nothing.
 */
export function callerRank(modes: DriverModes | null, mode: string): number {
  return ranked(modes, mode) ?? 0
}

/**
 * True when a caller in this mode may run a tool that changes something.
 * The narrowest mode (rank 0) and an unranked mode refuse it.
 */
export function mayChange(modes: DriverModes | null, mode: string): boolean {
  return callerRank(modes, mode) > 0
}
