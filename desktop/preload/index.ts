// The preload: one object on `window`, through contextBridge. Its type is the
// contract (desktop/contract.ts), so a call that the contract marks as built
// and no feature gives fails the type check. A later issue adds its feature
// file here, in the one list below.
//
// The window runs with `sandbox`, so this script can require only `electron`.
// desktop/build.ts bundles it into one file.

import { contextBridge } from "electron"

import { SHELL_GLOBAL, type ShellApi } from "../contract"
import { alertsCalls } from "./alerts"
import { externalCalls } from "./external"
import { folderCalls } from "./folder"
import { menusCalls } from "./menus"
import { runnerCalls } from "./runner"
import { themeCalls } from "./theme"
import { updateCalls } from "./update"
import { versionCalls } from "./version"

const api: ShellApi = {
  ...versionCalls,
  ...externalCalls,
  ...themeCalls,
  ...folderCalls,
  ...alertsCalls,
  ...runnerCalls,
  ...updateCalls,
  ...menusCalls,
}

contextBridge.exposeInMainWorld(SHELL_GLOBAL, api)
