import { type RunnerUpdateState, type ShellApi } from "../contract"
import { invoke, listen } from "./invoke"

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
  onRunnerUpdate: (callback) =>
    listen("onRunnerUpdate", (state) => callback(state as RunnerUpdateState)),
}
