import { ipcRenderer, type IpcRendererEvent } from "electron"

import { channelOf, type ShellApi } from "../contract"

/** Calls the IPC handler of a preload call in the main process. */
export function invoke(
  call: keyof ShellApi,
  ...args: unknown[]
): Promise<unknown> {
  return ipcRenderer.invoke(channelOf(call), ...args)
}

/**
 * Listens to the messages of the main process for a preload call. The
 * window gets the value only, never the event of the IPC. Gives the
 * function that ends the listen.
 */
export function listen(
  call: keyof ShellApi,
  onValue: (value: unknown) => void,
): () => void {
  const listener = (_event: IpcRendererEvent, value: unknown) => {
    onValue(value)
  }
  ipcRenderer.on(channelOf(call), listener)
  return () => {
    ipcRenderer.removeListener(channelOf(call), listener)
  }
}
