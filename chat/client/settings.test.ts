import { expect, test } from "bun:test"

import { createCommand, newThreadModelPick } from "./new-thread"
import { CLAUDE_PROVIDER } from "./providers"
import {
  lastModel,
  placeDefault,
  repositoryMode,
  storedSettings,
  withLastModel,
  withRepositorySettings,
} from "./settings"
import { memoryStorage } from "./threads"

// Issue 10, test 2: "a repository override of where new threads run is
// lost". The repository page writes "New threads run on" and the default
// mode one at a time, and the new thread page reads both after a reload.
test("a repository set to Host keeps it across a mode write and a reload", () => {
  const storage = memoryStorage()
  const page = storedSettings(storage)
  page.write(
    withRepositorySettings(page.read(), "example/app", { runsOn: "host" }),
  )
  page.write(
    withRepositorySettings(page.read(), "example/app", { mode: "plan" }),
  )

  const reloaded = storedSettings(storage).read()
  expect(reloaded.newThreadRunsOn).toBe("mac")
  // A host runner that speaks the protocol: the place chip starts on Host.
  expect(placeDefault(reloaded, "example/app", true)).toBe("host")
  // None yet (decision 0014, item 4): This Mac.
  expect(placeDefault(reloaded, "example/app", false)).toBe("mac")
  expect(placeDefault(reloaded, "example/web", true)).toBe("mac")

  // The default mode goes with the next thread.create of the repository.
  const command = createCommand(
    {
      runner: "runner-01",
      provider: CLAUDE_PROVIDER,
      place: { folder: "/home/user/code/app", repository: "example/app" },
      model: "claude-opus-5-5",
      mode: repositoryMode(reloaded, "example/app", CLAUDE_PROVIDER),
      text: "Fix the start list",
    },
    () => "id",
  )
  expect(command.permissionMode).toBe("plan")

  // "Use the default" for both: the repository leaves the list.
  const cleared = withRepositorySettings(reloaded, "example/app", {
    runsOn: undefined,
    mode: undefined,
  })
  expect(cleared.repositories).toEqual({})
})

// A new thread starts on the model that the owner picked last, and a model
// that the provider no longer lists must not reach `thread.create`.
test("the last model comes back after a reload, and a model that is gone falls back to Default", () => {
  const storage = memoryStorage()
  const page = storedSettings(storage)
  page.write(withLastModel(page.read(), "claude", "claude-haiku-5-5"))

  const reloaded = storedSettings(storage).read()
  expect(lastModel(reloaded, CLAUDE_PROVIDER)).toBe("claude-haiku-5-5")
  expect(lastModel(reloaded, { ...CLAUDE_PROVIDER, models: [] })).toBeNull()
  expect(lastModel(reloaded, { ...CLAUDE_PROVIDER, id: "other" })).toBeNull()
})

test("the new thread page forgets the effort on reload or keeps a level the model dropped", () => {
  const storage = memoryStorage()
  const page = storedSettings(storage)
  page.write(withLastModel(page.read(), "claude", "m", "high"))
  const saved = storedSettings(storage).read()
  const pick = (efforts: string[]) => {
    const provider = {
      ...CLAUDE_PROVIDER,
      models: [{ value: "m", label: "M", efforts, defaultEffort: "low" }],
    }
    return newThreadModelPick(
      provider,
      lastModel(saved, provider),
      saved.lastEfforts[provider.id],
    ).effort
  }
  expect(pick(["low", "high"])?.value).toBe("high")
  expect(pick(["low"])?.value).toBe("low")
  expect(pick([])).toBeUndefined()
})
