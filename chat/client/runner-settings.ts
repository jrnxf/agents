// The settings of the runner itself (desktop shell spec 5.14, its issue 10):
// the keep-awake, "Resume a cut turn after a restart", and the override of
// "resume a cut turn" for each repository. The owner answered that they live
// on the runner, behind a settings path. The protocol has no such path yet
// (spec 5.24), so the real runner gives `noRunnerSettings`: the screens show,
// their switches are off, and they read "Needs a newer runner". The fake
// gives the path in a dev build and in tests.
import { z } from "zod"

import type { StoragePort } from "./threads"

/** "Keep the Mac awake while a turn runs" (runner spec 5.6). */
export type KeepAwake = "off" | "power" | "battery"

export type RunnerSettingsValues = {
  keepAwake: KeepAwake
  /** "Resume a cut turn after a restart" (runner spec 7, item 2). */
  resumeCutTurn: boolean
  /** The override of each repository, by its `repository` name. */
  repositories: Readonly<Record<string, { resumeCutTurn?: boolean }>>
}

/** One change that the screens send. A null override uses the default. */
export type RunnerSettingsChange =
  | { keepAwake: KeepAwake }
  | { resumeCutTurn: boolean }
  | { repository: string; resumeCutTurn: boolean | null }

/** The defaults of the runner spec: on power only, and resume on. */
export const DEFAULT_RUNNER_SETTINGS: RunnerSettingsValues = {
  keepAwake: "power",
  resumeCutTurn: true,
  repositories: {},
}

/** Where the runner settings live: the settings path of the runner. */
export type RunnerSettings = {
  /** The settings. Null: the runner has no settings path. */
  read(): Promise<RunnerSettingsValues | null>
  /** Writes one change, and gives the settings after it. */
  write(change: RunnerSettingsChange): Promise<RunnerSettingsValues>
}

/**
 * The runner of today: it has no settings path (spec 5.24), so the screens
 * read "Needs a newer runner" and send nothing.
 */
export const noRunnerSettings: RunnerSettings = {
  read: () => Promise.resolve(null),
  write: () => Promise.reject(new Error("The runner has no settings path.")),
}

/** The settings after one change. */
export function applyRunnerChange(
  values: RunnerSettingsValues,
  change: RunnerSettingsChange,
): RunnerSettingsValues {
  if ("keepAwake" in change) return { ...values, keepAwake: change.keepAwake }
  if (!("repository" in change)) {
    return { ...values, resumeCutTurn: change.resumeCutTurn }
  }
  const others = Object.fromEntries(
    Object.entries(values.repositories).filter(
      ([name]) => name !== change.repository,
    ),
  )
  return {
    ...values,
    repositories:
      change.resumeCutTurn === null
        ? others
        : {
            ...others,
            [change.repository]: { resumeCutTurn: change.resumeCutTurn },
          },
  }
}

/**
 * "Resume a cut turn" for the threads of a repository: its override, else
 * the setting of the runner.
 */
export function resumesCutTurn(
  values: RunnerSettingsValues,
  repository: string | undefined,
): boolean {
  const own =
    repository === undefined
      ? undefined
      : values.repositories[repository]?.resumeCutTurn
  return own ?? values.resumeCutTurn
}

/** The key of the fake settings in the storage port. */
export const FAKE_RUNNER_SETTINGS_KEY = "agents.fake-runner-settings.v1"

const valuesSchema = z.object({
  keepAwake: z.enum(["off", "power", "battery"]).catch("power"),
  resumeCutTurn: z.boolean().catch(true),
  repositories: z
    .record(z.string(), z.object({ resumeCutTurn: z.boolean().optional() }))
    .catch({}),
})

/**
 * The fake settings path, for a dev build and for tests. It keeps the
 * settings in a storage port, so a reload of the page reads them again, as
 * a reload reads the runner.
 */
export function fakeRunnerSettings(storage: StoragePort): RunnerSettings {
  function load(): RunnerSettingsValues {
    const text = storage.get(FAKE_RUNNER_SETTINGS_KEY)
    if (text === null) return DEFAULT_RUNNER_SETTINGS
    try {
      const parsed = valuesSchema.safeParse(JSON.parse(text))
      return parsed.success ? parsed.data : DEFAULT_RUNNER_SETTINGS
    } catch {
      return DEFAULT_RUNNER_SETTINGS
    }
  }
  return {
    read: () => Promise.resolve(load()),
    write(change) {
      const next = applyRunnerChange(load(), change)
      storage.set(FAKE_RUNNER_SETTINGS_KEY, JSON.stringify(next))
      return Promise.resolve(next)
    },
  }
}
