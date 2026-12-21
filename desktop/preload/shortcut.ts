import { type ShellApi } from "../contract"
import { invoke } from "./invoke"

export const shortcutCalls: Pick<ShellApi, "setShortcut"> = {
  setShortcut: (key) => invoke("setShortcut", key) as Promise<{ ok: boolean }>,
}
