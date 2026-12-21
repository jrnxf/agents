import { ipcRenderer, type IpcRendererEvent } from "electron"

import { channelOf, type RunnerUpdateState, type ShellApi } from "../contract"
import { invoke } from "./invoke"

export const runnerCalls: Pick<
  ShellApi,
  | "startRunner"
  | "stopRunner"
  | "removeRunner"
  | "getRunnerUpdate"
  | "onRunnerUpdate"
  | "updateRunnerNow"
  | "showRunnerLog"
> = {
  startRunner: () => invoke("startRunner") as Promise<void>,
  stopRunner: () => invoke("stopRunner") as Promise<void>,
  removeRunner: () => invoke("removeRunner") as Promise<void>,
  getRunnerUpdate: () =>
    invoke("getRunnerUpdate") as Promise<RunnerUpdateState>,
  updateRunnerNow: () => invoke("updateRunnerNow") as Promise<void>,
  showRunnerLog: () => invoke("showRunnerLog") as Promise<void>,
  onRunnerUpdate(callback) {
    // The window gets the state only, never the event of the IPC.
    const listener = (_event: IpcRendererEvent, state: RunnerUpdateState) => {
      callback(state)
    }
    ipcRenderer.on(channelOf("onRunnerUpdate"), listener)
    return () => {
      ipcRenderer.removeListener(channelOf("onRunnerUpdate"), listener)
    }
  },
}
