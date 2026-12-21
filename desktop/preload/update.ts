import { type ShellApi, type UpdateState } from "../contract"
import { invoke, listen } from "./invoke"

export const updateCalls: Pick<
  ShellApi,
  "getUpdate" | "onUpdate" | "restartToUpdate"
> = {
  getUpdate: () => invoke("getUpdate") as Promise<UpdateState>,
  restartToUpdate: () => invoke("restartToUpdate") as Promise<void>,
  onUpdate: (callback) =>
    listen("onUpdate", (state) => callback(state as UpdateState)),
}
