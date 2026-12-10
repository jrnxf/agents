// The disk limit of a workspace (M4 6.9): the service measures the volume of
// each run that runs, at the start of a stream and then each minute. A volume
// cannot have a size limit on this host, so the measure is the limit.

import type { Sandbox } from "../sandbox"

export const DISK_CHECK_MS = 60_000

/**
 * How long one measure may take. A hung Podman fails the measure, and the
 * next one tries again, so the watch never stops at one call. Measured: `du`
 * reads about 59,000 files a second (160,000 files in 2.7 s at a load of 26
 * on 12 processors). So this covers about 3.5 million files, and a volume at
 * the default limit of 4 GB holds about 1 million files of 4 KiB.
 */
export const DISK_MEASURE_LIMIT_MS = 60_000

export type DiskWatch = { stop(): void }

/**
 * Measures the volume of one run until `stop`. Gives each measure to
 * `onMeasure`, which keeps the peak and the last measure (ticket loop
 * spec 5.8). Calls `onOver`
 * one time, when the volume holds more than the limit. A measure that fails
 * goes to the log, and the next one tries again.
 */
export function watchDisk(options: {
  sandbox: Sandbox
  runId: string
  limitBytes: number
  intervalMs: number
  log: (message: string) => void
  onMeasure?: (bytes: number) => void
  onOver: () => void
}): DiskWatch {
  const { sandbox, runId, limitBytes, intervalMs, log, onMeasure, onOver } =
    options
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined

  // The next measure starts after the end of this one, so a slow disk never
  // has two measures of one volume.
  async function measure(): Promise<void> {
    try {
      // /tmp is a volume of the run too, and the limit counts it.
      const bytes = await sandbox.volumeBytes(runId, {
        scratch: true,
        timeLimitMs: DISK_MEASURE_LIMIT_MS,
      })
      if (stopped) return
      onMeasure?.(bytes)
      if (bytes > limitBytes) {
        stopped = true
        onOver()
        return
      }
    } catch (error) {
      if (stopped) return
      const text = error instanceof Error ? error.message : String(error)
      log(
        `The volume of the run ${runId} could not be measured: ${text.split("\n")[0]}`,
      )
    }
    timer = setTimeout(() => void measure(), intervalMs)
    timer.unref?.()
  }

  void measure()

  return {
    stop() {
      stopped = true
      clearTimeout(timer)
    },
  }
}
