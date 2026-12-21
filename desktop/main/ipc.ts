// Registers the IPC handlers of each feature behind the origin check. An
// IPC handler must check `event.senderFrame.origin` at once (Electron
// security guide): only the main frame of the app origin may call the shell.
// A sandboxed frame has the origin `null`, and a frame of another origin has
// its own, so both are refused.

import { ipcMain, type IpcMainInvokeEvent } from "electron"

import { APP_ORIGIN, channelOf, type ShellApi } from "../contract"
import { type Feature, type Handler, type ShellContext } from "./feature"

export function fromApp(
  event: Pick<IpcMainInvokeEvent, "senderFrame">,
): boolean {
  const frame = event.senderFrame
  return frame !== null && frame.origin === APP_ORIGIN && frame.parent === null
}

export function registerHandlers(
  features: readonly Feature[],
  context: ShellContext,
): void {
  const seen = new Set<string>()
  for (const feature of features) {
    const entries = Object.entries(feature.handlers ?? {}) as [
      keyof ShellApi,
      Handler,
    ][]
    for (const [call, handler] of entries) {
      if (seen.has(call)) throw new Error(`Two features handle ${call}`)
      seen.add(call)
      ipcMain.handle(channelOf(call), (event, ...args: unknown[]) => {
        if (!fromApp(event)) {
          console.warn(
            `[ipc] refused ${call} from ${event.senderFrame?.origin ?? "(no frame)"}`,
          )
          throw new Error("Refused: the call did not come from the app.")
        }
        return handler(context, ...args)
      })
    }
  }
}
