// The runner settings of the window (desktop shell spec 5.14, issue 10): the
// `RunnerSettings` port that the This Mac group and the repository page read
// and write. The runner of today has no settings path (spec 5.24), so the
// shell gets `noRunnerSettings`, and the screens read "Needs a newer
// runner". A dev build in the browser reads the fake source as its runner,
// so it gets the fake settings path, kept in the window.
import {
  fakeRunnerSettings,
  noRunnerSettings,
  noRunnerSettingsPath,
  runnerSettingsPath,
  type RunnerRequest,
  type RunnerSettings,
  type RunnerSettingsChange,
  type RunnerSettingsPath,
  type RunnerSettingsValues,
} from "@jrnxf/agents/chat/client"
import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  type RunnerSettings as RunnerPathSettings,
  type RunnerSettingsPatch,
} from "@jrnxf/agents/chat/protocol"
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"
import * as React from "react"

import {
  FAKE_BASE,
  fakeSource,
  toBridge,
  windowStorage,
} from "./thread-sources"
import { toast } from "@/components/ui/toast"
import { shell } from "@/lib/shell"

/**
 * The window reads a runner of this Mac: the shell does, and a dev build in
 * the browser reads the fake source as one. The browser app has none, so it
 * hides the This Mac group (spec 5.14).
 */
export const readsMacRunner: boolean =
  shell !== undefined || import.meta.env.DEV

export const appRunnerSettings: RunnerSettings =
  shell === undefined && import.meta.env.DEV
    ? fakeRunnerSettings(windowStorage)
    : noRunnerSettings

const runnerSettingsKey = ["runner-settings"] as const

export function runnerSettingsQuery(port: RunnerSettings) {
  return queryOptions({
    queryKey: runnerSettingsKey,
    queryFn: () => port.read(),
  })
}

/**
 * Sends one change to the runner. It sends nothing to a runner with no
 * settings path, or before the first read. The screen then shows what the
 * runner answers, not what it asked for.
 */
export async function changeRunnerSetting(
  client: QueryClient,
  port: RunnerSettings,
  change: RunnerSettingsChange,
): Promise<void> {
  const held = client.getQueryData<RunnerSettingsValues | null>(
    runnerSettingsKey,
  )
  if (held === undefined || held === null) return
  // A read that runs now could land after the write, with the old values.
  await client.cancelQueries({ queryKey: runnerSettingsKey })
  const next = await port.write(change)
  client.setQueryData(runnerSettingsKey, next)
}

export type RunnerSettingsView = {
  /** Undefined while the first read runs. Null: no settings path. */
  values: RunnerSettingsValues | null | undefined
  change(change: RunnerSettingsChange): void
}

/** The runner settings of the app, for the screens. */
export function useRunnerSettings(): RunnerSettingsView {
  const client = useQueryClient()
  const { data } = useQuery({
    ...runnerSettingsQuery(appRunnerSettings),
    enabled: readsMacRunner,
  })
  const change = React.useCallback(
    (next: RunnerSettingsChange) => {
      changeRunnerSetting(client, appRunnerSettings, next).catch(() => {
        toast.add({
          title: "The runner did not save the setting.",
          description: "Try again.",
          timeout: 8_000,
        })
      })
    },
    [client],
  )
  return { values: data, change }
}

// The settings path of the runner (tools for threads issue 07): the shell
// reads it through the bridge, and a dev build in the browser reads the fake
// source. The browser app has no runner, so it gets no path.

export function runnerRequest(
  send: (request: Request) => Promise<Response>,
): RunnerRequest {
  return (path, init = {}) => {
    const headers = new Headers(init.headers)
    headers.set(PROTOCOL_VERSION_HEADER, String(PROTOCOL_VERSION))
    return send(new Request(new URL(path, FAKE_BASE), { ...init, headers }))
  }
}

export const appRunnerSettingsPath: RunnerSettingsPath = shell
  ? runnerSettingsPath(runnerRequest(toBridge))
  : import.meta.env.DEV
    ? runnerSettingsPath(
        runnerRequest(async (request) => (await fakeSource()).fetch(request)),
      )
    : noRunnerSettingsPath

const settingsPathKey = ["runner-settings-path"] as const

export type RunnerSettingsPathView = {
  /** Undefined while the first read runs. Null: no settings path. */
  values: RunnerPathSettings | null | undefined
  change(patch: RunnerSettingsPatch): void
}

/** The settings path of the runner of the app, for the screens. */
export function useRunnerSettingsPath(): RunnerSettingsPathView {
  const client = useQueryClient()
  const { data } = useQuery({
    queryKey: settingsPathKey,
    queryFn: () => appRunnerSettingsPath.read(),
    enabled: readsMacRunner,
  })
  const change = React.useCallback(
    (patch: RunnerSettingsPatch) => {
      const write = async () => {
        await client.cancelQueries({ queryKey: settingsPathKey })
        client.setQueryData(
          settingsPathKey,
          await appRunnerSettingsPath.write(patch),
        )
      }
      write().catch(() => {
        toast.add({
          title: "The runner did not save the setting.",
          description: "Try again.",
          timeout: 8_000,
        })
      })
    },
    [client],
  )
  return { values: data, change }
}
