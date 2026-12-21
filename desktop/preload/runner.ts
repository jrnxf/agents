import { type ShellApi } from "../contract"
import { invoke } from "./invoke"

export const runnerCalls: Pick<ShellApi, "startRunner"> = {
  startRunner: () => invoke("startRunner") as Promise<void>,
}
