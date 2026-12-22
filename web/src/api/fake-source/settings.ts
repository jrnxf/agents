// The settings path of the fake runner (tools for threads spec 5.11):
// `GET` and `PATCH /v1/settings`, as `runner/server/server.ts` serves them.
// The settings live in the memory of the source, as the store does.
import {
  runnerSettingsPatchSchema,
  type RunnerSettings,
} from "@jrnxf/agents/chat/protocol"

import { problem, type FakeModule } from "./http"

import type { FakeStore } from "./store"

const held = new WeakMap<FakeStore, RunnerSettings>()

async function patched(request: Request, store: FakeStore): Promise<Response> {
  const patch = runnerSettingsPatchSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!patch.success) {
    return problem(400, "settings_invalid", "The body is not a settings patch.")
  }
  const { autoFix } = patch.data
  const next = autoFix === undefined ? settingsOf(store) : { autoFix }
  held.set(store, next)
  return Response.json(next)
}

function settingsOf(store: FakeStore): RunnerSettings {
  return held.get(store) ?? { autoFix: false }
}

export const settingsModule: FakeModule = {
  name: "settings",
  handle(request, url, store) {
    if (url.pathname !== "/v1/settings") return null
    if (request.method === "GET") return Response.json(settingsOf(store))
    if (request.method === "PATCH") return patched(request, store)
    return null
  },
}
