// The keep-awake of the runner (runner issue 05). It joins the decision, the
// holder and the watch of the power source. The thread host tells it how
// many turns run. It is for macOS only (runner spec 5.6): on another OS it
// starts no process, as no pmset and no caffeinate exist there.
import {
  type AwakeSetting,
  DEFAULT_AWAKE_SETTING,
  decide,
  type PowerSource,
} from "./decide"
import { makeHolder, spawnChild, type Start } from "./holder"
import { pmsetPower, type ReadPower } from "./power"

export type KeepAwake = {
  /** Set the number of turns that run now. */
  setTurns(turns: number): void
  setSetting(setting: AwakeSetting): void
  /** True while a caffeinate process holds the Mac awake. */
  readonly holding: boolean
  /** Stop the watch and let go. */
  stop(): void
}

export type KeepAwakeOptions = {
  setting?: AwakeSetting
  start?: Start
  readPower?: ReadPower
  /** The pid that caffeinate waits on. The default is the runner. */
  pid?: number
  /** The default is the OS of the runner. */
  platform?: NodeJS.Platform
}

/** The keep-awake off macOS: it holds nothing and starts nothing. */
const idle: KeepAwake = {
  setTurns() {},
  setSetting() {},
  holding: false,
  stop() {},
}

export function makeKeepAwake(options: KeepAwakeOptions = {}): KeepAwake {
  if ((options.platform ?? process.platform) !== "darwin") return idle
  const holder = makeHolder({
    start: options.start ?? spawnChild,
    pid: options.pid,
    onLost: () => update(),
  })
  let setting = options.setting ?? DEFAULT_AWAKE_SETTING
  let turns = 0
  // Until the first reading, act as on battery: a wrong hold drains the
  // battery, and the first reading comes in a few ms.
  let source: PowerSource = "battery"
  let stopped = false

  const update = () => {
    if (stopped) return
    holder.apply(decide({ turns, source, setting }))
  }

  const watch = (options.readPower ?? pmsetPower())((next) => {
    source = next
    update()
  })

  return {
    setTurns(next) {
      turns = next
      update()
    },
    setSetting(next) {
      setting = next
      update()
    },
    get holding() {
      return holder.holding
    },
    stop() {
      stopped = true
      watch.stop()
      holder.apply("let-go")
    },
  }
}
