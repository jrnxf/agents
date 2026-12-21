import { type ShellApi } from "../contract"
import { invoke } from "./invoke"

export const loginCalls: Pick<ShellApi, "getOpenAtLogin" | "setOpenAtLogin"> = {
  getOpenAtLogin: () => invoke("getOpenAtLogin") as Promise<boolean>,
  setOpenAtLogin: (on) => invoke("setOpenAtLogin", on) as Promise<void>,
}
