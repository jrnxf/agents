// The shape of one feature of the main process. A later issue adds a file
// with one feature and one line in features.ts, and does not grow index.ts.

import { type BrowserWindow } from "electron"

import { type ShellApi } from "../contract"

/** What the shell gives each feature. */
export type ShellContext = {
  /** The one window, or null before it exists. */
  window(): BrowserWindow | null
  /** The folder of the files of the shell (the theme copy, the window place). */
  dataDir: string
  /** The test mode: the window never shows. */
  hidden: boolean
}

/**
 * The IPC handler of a preload call. The arguments come from the window, so
 * they are not trusted: each handler checks them. The origin check runs
 * before (ipc.ts). The context comes first.
 */
export type Handler = (context: ShellContext, ...args: unknown[]) => unknown

export type Feature = {
  name: string
  /** The handlers of the preload calls of this feature, by call name. */
  handlers?: { [Call in keyof ShellApi]?: Handler }
  /** Runs once, after the window exists. */
  start?(context: ShellContext): void
}
