// The entry of the main process. It reads the environment and starts the
// shell. A feature goes in features.ts, not here.
//
// AGENTS_DESKTOP_HIDDEN=1 is the test mode: the window never shows and the
// app has no Dock icon, so a check can drive the app with no window on the
// screen. AGENTS_DESKTOP_DATA sets the data folder, so a check starts clean.
// AGENTS_DESKTOP_DEBUG_PORT sets the debug port of a build that is not
// packaged (default 0: Chromium picks a free one). Chromium logs the port
// ("DevTools listening on ws://127.0.0.1:<port>/…") and writes it to the
// DevToolsActivePort file of the data folder.

import { app } from "electron"
import { join } from "node:path"

import { APP_NAME } from "../identity"
import { registerScheme, start } from "./shell"
import { firstPath, linksReady, listenForLinks } from "./thread-links"

// The name of the menu, the Dock and the data folder. Without it, Electron
// takes the name of desktop/package.json ("@jrnxf/agents-desktop"). It
// comes before any path read, as the data folder takes its name from it.
app.setName(APP_NAME)

const hidden = process.env.AGENTS_DESKTOP_HIDDEN === "1"
const dataOverride = process.env.AGENTS_DESKTOP_DATA
if (dataOverride !== undefined && dataOverride !== "") {
  app.setPath("userData", dataOverride)
}

// The debug port is for the dev build only.
const debug = !app.isPackaged
if (debug && !app.commandLine.hasSwitch("remote-debugging-port")) {
  app.commandLine.appendSwitch(
    "remote-debugging-port",
    process.env.AGENTS_DESKTOP_DEBUG_PORT ?? "0",
  )
}

if (hidden && process.platform === "darwin") {
  app.setActivationPolicy("accessory")
  app.dock?.hide()
}

registerScheme()
listenForLinks({ hidden })

const root = app.getAppPath()
start({
  // The package keeps the web build in its Resources folder
  // (desktop/scripts/package.ts). A dev build reads web/dist of the checkout.
  webRoot: app.isPackaged
    ? join(process.resourcesPath, "web")
    : join(root, "..", "web", "dist"),
  preload: join(root, "dist", "preload.cjs"),
  dataDir: app.getPath("userData"),
  hidden,
  firstPath,
})
  .then(linksReady)
  .catch((error: unknown) => {
    console.error(`[shell] could not start: ${String(error)}`)
    app.exit(1)
  })
