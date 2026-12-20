import { type ShellApi } from "../contract"
import { invoke } from "./invoke"

export const folderCalls: Pick<ShellApi, "chooseFolder"> = {
  chooseFolder: () => invoke("chooseFolder") as Promise<string | null>,
}
