import {
  type RemoteAddResult,
  type RemoteMachine,
  type RemoteRemoveResult,
  type RemoteStep,
  type RemoteTrustResult,
  type ShellApi,
} from "../contract"
import { invoke, listen } from "./invoke"

// A machine over SSH (desktop shell issue 19). No call gives a key: ssh
// keeps those in the owner's own files.
export const remoteCalls: Pick<
  ShellApi,
  | "remoteMachines"
  | "trustRemoteHost"
  | "addRemoteMachine"
  | "onRemoteAddStep"
  | "reconnectRemoteMachine"
  | "removeRemoteMachine"
> = {
  remoteMachines: () => invoke("remoteMachines") as Promise<RemoteMachine[]>,
  trustRemoteHost: (host, fingerprint) =>
    invoke("trustRemoteHost", host, fingerprint) as Promise<RemoteTrustResult>,
  addRemoteMachine: (host) =>
    invoke("addRemoteMachine", host) as Promise<RemoteAddResult>,
  onRemoteAddStep: (callback) =>
    listen("onRemoteAddStep", (value) => {
      callback(value as RemoteStep)
    }),
  reconnectRemoteMachine: (id) =>
    invoke("reconnectRemoteMachine", id) as Promise<RemoteAddResult>,
  removeRemoteMachine: (id, what) =>
    invoke("removeRemoteMachine", id, what) as Promise<RemoteRemoveResult>,
}
