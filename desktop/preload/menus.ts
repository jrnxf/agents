import { ipcRenderer, type IpcRendererEvent } from "electron"

import {
  channelOf,
  MENU_COMMANDS,
  type MenuCommand,
  type ShellApi,
} from "../contract"
import { invoke } from "./invoke"

function isMenuCommand(value: unknown): value is MenuCommand {
  return MENU_COMMANDS.some((command) => command === value)
}

export const menusCalls: Pick<ShellApi, "onMenu" | "setMenuKeys"> = {
  setMenuKeys: (keys) => invoke("setMenuKeys", keys) as Promise<void>,
  onMenu(callback) {
    // The window gets the command only, never the event of the IPC.
    const listener = (_event: IpcRendererEvent, command: unknown) => {
      if (isMenuCommand(command)) callback(command)
    }
    ipcRenderer.on(channelOf("onMenu"), listener)
    return () => {
      ipcRenderer.removeListener(channelOf("onMenu"), listener)
    }
  },
}
