import { type ShellApi, type ShowIn } from "../contract"
import { invoke } from "./invoke"

export const trayCalls: Pick<ShellApi, "getShowIn" | "setShowIn"> = {
  getShowIn: () => invoke("getShowIn") as Promise<ShowIn>,
  setShowIn: (where) => invoke("setShowIn", where) as Promise<void>,
}
