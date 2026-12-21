// A fake `electron` module for the unit tests of the main process. The real
// module needs the Electron binary, which no unit test job downloads. Each
// fake records what the shell asked of it, so a test reads the options of
// the window, the IPC handlers and the permission handlers.
//
// Call installElectron() at the top of a test file, then import the code
// under test with `await import(...)`: a static import would load the real
// module first.

import { mock } from "bun:test"

type Listener = (...args: unknown[]) => unknown

class Emitter {
  listeners = new Map<string, Listener[]>()
  on(name: string, listener: Listener) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener])
    return this
  }
  once(name: string, listener: Listener) {
    return this.on(name, listener)
  }
  emit(name: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(name) ?? []) listener(...args)
  }
}

export class FakeWebContents extends Emitter {
  windowOpenHandler: Listener | null = null
  /** Each message sent to the window, as [channel, ...args]. */
  sent: unknown[][] = []
  send(channel: string, ...args: unknown[]) {
    this.sent.push([channel, ...args])
  }
  setWindowOpenHandler(handler: Listener) {
    this.windowOpenHandler = handler
  }
}

export class FakeWindow extends Emitter {
  options: Record<string, unknown>
  webContents = new FakeWebContents()
  loaded: string[] = []
  visible = false
  background: string | null = null
  constructor(options: Record<string, unknown>) {
    super()
    this.options = options
    electron.windows.push(this)
  }
  async loadURL(url: string) {
    this.loaded.push(url)
  }
  show() {
    this.visible = true
  }
  hide() {
    this.visible = false
  }
  focus() {
    this.focused = true
  }
  focused = false
  isDestroyed() {
    return false
  }
  setBackgroundColor(color: string) {
    this.background = color
  }
  getNormalBounds() {
    return { x: 0, y: 0, width: 1512, height: 945 }
  }
}

type PermissionRequest = (
  contents: unknown,
  permission: string,
  done: (allowed: boolean) => void,
  details: { requestingUrl?: string; isMainFrame: boolean },
) => void
type PermissionCheck = (
  contents: unknown,
  permission: string,
  origin: string,
  details: { isMainFrame: boolean },
) => boolean

/** An alert. `shown` turns true at show(); a test emits `click` on it. */
export class FakeNotification extends Emitter {
  options: { title?: string; body?: string }
  shown = false
  constructor(options: { title?: string; body?: string }) {
    super()
    this.options = options
    electron.notifications.push(this)
  }
  show() {
    this.shown = true
  }
}

/** The Dock of macOS: only its badge. */
const dock = {
  badge: "",
  hide: () => undefined,
  setBadge(text: string) {
    dock.badge = text
  },
  getBadge() {
    return dock.badge
  },
}

class FakeNativeTheme extends Emitter {
  themeSource = "system"
  /** Set by a test: the scheme that the system uses. */
  systemDark = false
  get shouldUseDarkColors(): boolean {
    return (
      this.themeSource === "dark" ||
      (this.themeSource === "system" && this.systemDark)
    )
  }
}
const nativeTheme = new FakeNativeTheme()

export const electron = {
  windows: [] as FakeWindow[],
  notifications: [] as FakeNotification[],
  dock,
  /** The IPC handlers by channel. */
  handlers: new Map<string, Listener>(),
  /** What showOpenDialog resolves to. */
  dialogAnswer: { canceled: true, filePaths: [] as string[] },
  /** Each URL given to shell.openExternal. */
  opened: [] as string[],
  permissionRequest: null as PermissionRequest | null,
  permissionCheck: null as PermissionCheck | null,
  /** The listener of `webRequest.onBeforeRequest`. */
  beforeRequest: null as Listener | null,
  nativeTheme,
  reset() {
    electron.windows.length = 0
    electron.notifications.length = 0
    dock.badge = ""
    electron.handlers.clear()
    electron.dialogAnswer = { canceled: true, filePaths: [] }
    electron.opened.length = 0
    electron.permissionRequest = null
    electron.permissionCheck = null
    electron.beforeRequest = null
    nativeTheme.themeSource = "system"
    nativeTheme.systemDark = false
    nativeTheme.listeners.clear()
  },
}

const app = Object.assign(new Emitter(), {
  isPackaged: false,
  whenReady: async () => undefined,
  getAppPath: () => "/app",
  getPath: () => "/data",
  setPath: () => undefined,
  exit: () => undefined,
  setActivationPolicy: () => undefined,
  dock,
  commandLine: { hasSwitch: () => false, appendSwitch: () => undefined },
})

const fake = {
  app,
  BrowserWindow: FakeWindow,
  Notification: FakeNotification,
  nativeTheme,
  ipcMain: {
    handle(channel: string, handler: Listener) {
      if (electron.handlers.has(channel)) {
        throw new Error(`A second handler for ${channel}`)
      }
      electron.handlers.set(channel, handler)
    },
  },
  dialog: {
    showOpenDialog: async () => electron.dialogAnswer,
  },
  shell: {
    openExternal: async (url: string) => {
      electron.opened.push(url)
    },
  },
  protocol: {
    registerSchemesAsPrivileged: () => undefined,
    handle: () => undefined,
  },
  session: {
    defaultSession: {
      setPermissionRequestHandler(handler: PermissionRequest) {
        electron.permissionRequest = handler
      },
      setPermissionCheckHandler(handler: PermissionCheck) {
        electron.permissionCheck = handler
      },
      webRequest: {
        onBeforeRequest(_filter: unknown, listener: Listener) {
          electron.beforeRequest = listener
        },
      },
    },
  },
  screen: {
    getAllDisplays: () => [
      { workArea: { x: 0, y: 0, width: 1512, height: 945 } },
    ],
  },
  contextBridge: { exposeInMainWorld: () => undefined },
  ipcRenderer: { invoke: async () => undefined, on: () => undefined },
}

/** Puts the fake in place of `electron` for this test run. */
export function installElectron(): typeof electron {
  void mock.module("electron", () => ({ ...fake, default: fake }))
  return electron
}
