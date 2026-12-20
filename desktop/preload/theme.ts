import { type ShellApi } from "../contract"
import { invoke } from "./invoke"

export const themeCalls: Pick<ShellApi, "setTheme"> = {
  setTheme: (theme) => invoke("setTheme", theme) as Promise<void>,
}
