import { type ShellApi } from "../contract"
import { invoke } from "./invoke"

export const appIconCalls: Pick<ShellApi, "setAppIcon"> = {
  setAppIcon: (icon) => invoke("setAppIcon", icon) as Promise<void>,
}
