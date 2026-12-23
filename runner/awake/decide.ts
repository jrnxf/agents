// The keep-awake decision (runner issue 05, spec section 5.6). It is pure:
// the same input gives the same output, and it does no I/O.

/** Where the Mac takes its power from. */
export type PowerSource = "power" | "battery"

/**
 * The owner setting. `off` never holds. `power` holds only on power, so a
 * trip on battery does not drain it. `battery` also holds on battery. The
 * names are those of the settings path (`keepAwakeSchema`).
 */
export type AwakeSetting = "off" | "power" | "battery"

/** Spec section 6, item 3: on, on power only. */
export const DEFAULT_AWAKE_SETTING: AwakeSetting = "power"

export type Decision = "hold" | "let-go"

export type DecideInput = {
  /** The number of turns that run now. */
  turns: number
  source: PowerSource
  setting: AwakeSetting
}

/** Hold only while a turn runs and the setting allows the power source. */
export function decide({ turns, source, setting }: DecideInput): Decision {
  // Written so that NaN lets go too.
  if (!(turns > 0)) return "let-go"
  if (setting === "battery") return "hold"
  if (setting === "power" && source === "power") return "hold"
  return "let-go"
}
