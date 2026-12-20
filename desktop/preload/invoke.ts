import { ipcRenderer } from "electron"

import { channelOf, type ShellApi } from "../contract"

/** Calls the IPC handler of a preload call in the main process. */
export function invoke(
  call: keyof ShellApi,
  ...args: unknown[]
): Promise<unknown> {
  return ipcRenderer.invoke(channelOf(call), ...args)
}
