import { ipcRenderer, type IpcRendererEvent } from "electron"

import { channelOf, type ShellApi } from "../contract"
import { invoke } from "./invoke"

export const alertsCalls: Pick<ShellApi, "notify" | "setNeedsYou" | "onGo"> = {
  notify: (alert) => invoke("notify", alert) as Promise<void>,
  setNeedsYou: (needsYou) => invoke("setNeedsYou", needsYou) as Promise<void>,
  onGo(callback) {
    // The window gets the path only, never the event of the IPC.
    const listener = (_event: IpcRendererEvent, path: unknown) => {
      if (typeof path === "string") callback(path)
    }
    ipcRenderer.on(channelOf("onGo"), listener)
    return () => {
      ipcRenderer.removeListener(channelOf("onGo"), listener)
    }
  },
}
