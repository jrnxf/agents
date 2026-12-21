import { ipcRenderer, type IpcRendererEvent } from "electron"

import { channelOf, GO_READY, type ShellApi } from "../contract"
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
    // A message with no listener is lost, so the main process holds each
    // path until the page says that it listens.
    ipcRenderer.send(GO_READY)
    return () => {
      ipcRenderer.removeListener(channelOf("onGo"), listener)
    }
  },
}
