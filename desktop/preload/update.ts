import { ipcRenderer, type IpcRendererEvent } from "electron"

import { channelOf, type ShellApi, type UpdateState } from "../contract"
import { invoke } from "./invoke"

export const updateCalls: Pick<
  ShellApi,
  "getUpdate" | "onUpdate" | "restartToUpdate"
> = {
  getUpdate: () => invoke("getUpdate") as Promise<UpdateState>,
  restartToUpdate: () => invoke("restartToUpdate") as Promise<void>,
  onUpdate(callback) {
    // The window gets the state only, never the event of the IPC.
    const listener = (_event: IpcRendererEvent, state: UpdateState) => {
      callback(state)
    }
    ipcRenderer.on(channelOf("onUpdate"), listener)
    return () => {
      ipcRenderer.removeListener(channelOf("onUpdate"), listener)
    }
  },
}
