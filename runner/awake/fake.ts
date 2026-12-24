// A real keep-awake on a fake process starter, for the tests of the core
// and the server: the Mac is on power, and no caffeinate starts.
import { makeKeepAwake, type KeepAwake } from "./keep-awake"

import type { Child } from "./holder"

/** A keep-awake on power, and whether it holds an assertion now. */
export function keepAwakeOnPower(): { awake: KeepAwake; held: () => boolean } {
  const children: (Child & { alive: boolean })[] = []
  const awake = makeKeepAwake({
    start: () => {
      let end: (() => void) | undefined
      const exited = new Promise<void>((resolve) => {
        end = resolve
      })
      const child = {
        alive: true,
        exited,
        kill() {
          child.alive = false
          end?.()
        },
      }
      children.push(child)
      return child
    },
    readPower: (onChange) => {
      onChange("power")
      return { stop() {} }
    },
    pid: 4242,
    platform: "darwin",
  })
  return { awake, held: () => children.some((child) => child.alive) }
}
