import { type HubPairResult, type HubState, type ShellApi } from "../contract"
import { invoke } from "./invoke"

// No call gives the credential of the hub: the main process keeps it.
export const hubCalls: Pick<ShellApi, "getHub" | "pairHub" | "leaveHub"> = {
  getHub: () => invoke("getHub") as Promise<HubState>,
  pairHub: (url, code) =>
    invoke("pairHub", url, code) as Promise<HubPairResult>,
  leaveHub: () => invoke("leaveHub") as Promise<HubState>,
}
