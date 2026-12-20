import { type ShellApi } from "../contract"
import { invoke } from "./invoke"

export const externalCalls: Pick<ShellApi, "openExternal"> = {
  openExternal: (url) => invoke("openExternal", url) as Promise<boolean>,
}
