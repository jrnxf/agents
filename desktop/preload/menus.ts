import { MENU_COMMANDS, type MenuCommand, type ShellApi } from "../contract"
import { invoke, listen } from "./invoke"

function isMenuCommand(value: unknown): value is MenuCommand {
  return MENU_COMMANDS.some((command) => command === value)
}

export const menusCalls: Pick<ShellApi, "onMenu" | "setMenuKeys"> = {
  setMenuKeys: (keys) => invoke("setMenuKeys", keys) as Promise<void>,
  onMenu: (callback) =>
    listen("onMenu", (command) => {
      if (isMenuCommand(command)) callback(command)
    }),
}
