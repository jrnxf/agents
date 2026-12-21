import {
  applyRunnerChange,
  DEFAULT_RUNNER_SETTINGS,
  type RunnerSettings,
  type RunnerSettingsChange,
  type RunnerSettingsValues,
} from "@jrnxf/agents/chat/client"
import { QueryClient } from "@tanstack/react-query"
import { expect, test } from "bun:test"

import { changeRunnerSetting, runnerSettingsQuery } from "./runner-settings"

/** A runner with a settings path, or with none (`path: false`). */
function runner({ path = true } = {}) {
  let values: RunnerSettingsValues = DEFAULT_RUNNER_SETTINGS
  const writes: RunnerSettingsChange[] = []
  const port: RunnerSettings = {
    read: () => Promise.resolve(path ? values : null),
    write(change) {
      writes.push(change)
      values = applyRunnerChange(values, change)
      return Promise.resolve(values)
    },
  }
  return { port, writes }
}

// Issue 10, test 1: "a runner setting changes on screen but not on the
// runner". The screen must show what the runner holds, so a reload (a new
// read) shows the change too.
test("a keep-awake change writes one change, and a reload reads it", async () => {
  const { port, writes } = runner()
  const client = new QueryClient()
  await client.fetchQuery(runnerSettingsQuery(port))
  await changeRunnerSetting(client, port, { keepAwake: "battery" })
  expect(writes).toEqual([{ keepAwake: "battery" }])
  expect(
    client.getQueryData(runnerSettingsQuery(port).queryKey)?.keepAwake,
  ).toBe("battery")

  const reloaded = new QueryClient()
  const read = await reloaded.fetchQuery(runnerSettingsQuery(port))
  expect(read?.keepAwake).toBe("battery")
})

// The real runner has no settings path yet (spec 5.24): the This Mac group
// reads "Needs a newer runner" and must send nothing.
test("a runner with no settings path gets no write", async () => {
  const { port, writes } = runner({ path: false })
  const client = new QueryClient()
  expect(await client.fetchQuery(runnerSettingsQuery(port))).toBeNull()
  await changeRunnerSetting(client, port, { keepAwake: "battery" })
  await changeRunnerSetting(client, port, {
    repository: "example/app",
    resumeCutTurn: false,
  })
  expect(writes).toEqual([])
})
