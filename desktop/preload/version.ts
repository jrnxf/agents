import { type ShellApi } from "../contract"
import { invoke } from "./invoke"

export const versionCalls: Pick<ShellApi, "version"> = {
  version: () => invoke("version") as Promise<string>,
}
