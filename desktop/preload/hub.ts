import {
  type HubLeaveResult,
  type HubPairResult,
  type HubReadResult,
  type HubState,
  type ShellApi,
} from "../contract"
import { invoke } from "./invoke"

// No call gives the credential of the hub: the main process keeps it.
export const hubCalls: Pick<
  ShellApi,
  "getHub" | "readHub" | "pairHub" | "leaveHub"
> = {
  getHub: () => invoke("getHub") as Promise<HubState>,
  readHub: (url) => invoke("readHub", url) as Promise<HubReadResult>,
  pairHub: (url, code) =>
    invoke("pairHub", url, code) as Promise<HubPairResult>,
  leaveHub: () => invoke("leaveHub") as Promise<HubLeaveResult>,
}
