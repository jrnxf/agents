// `bun run desktop:package`: makes a local `.app` of the shell for this Mac
// (desktop shell spec 5.21, issue 14). It holds the web build and the runner
// binary of this CPU, and it is unsigned: it never leaves the Mac.
//
//   bun run desktop:package [--sign adhoc] [--no-runner]
//
// `--sign adhoc` adds a free ad-hoc signature (`codesign -s -`), to measure
// what macOS allows with it (spec section 2). `--no-runner` leaves the
// runner binary out, for a quick check of the window: its build takes about
// 90s on a cold cache.
//
// The tool is @electron/packager, the engine of the package step of
// Electron Forge. The UI build needs only the `.app`, with no installer and
// no publisher, so the Forge CLI would add only a layer over the same call.
// The release job (spec section 10) can wrap this config in Forge later.
//
// The `.app` lands in build/desktop/. Its Resources folder holds `web/` (the
// web build) and `runner/tiller-runner` (issue 15 copies it out of the
// bundle at install).

import { packager } from "@electron/packager"
import { cp, mkdir, rename, rm } from "node:fs/promises"
import { arch } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { APP_ID, APP_NAME, LINK_SCHEME } from "../identity"
import { buildDockTile, DOCK_TILE_PLUGIN } from "./dock-tile"

const desktop = join(import.meta.dir, "..")
const root = join(desktop, "..")
const out = join(root, "build", "desktop")
const stage = join(out, "stage")

const { values } = parseArgs({
  options: {
    sign: { type: "string" },
    "no-runner": { type: "boolean", default: false },
  },
})
if (values.sign !== undefined && values.sign !== "adhoc") {
  throw new Error(`--sign takes adhoc, not ${values.sign}.`)
}
if (process.platform !== "darwin") {
  throw new Error("The package is a Mac app: run it on a Mac.")
}
const cpu = arch()
if (cpu !== "arm64" && cpu !== "x64") throw new Error(`No Mac CPU: ${cpu}.`)

async function run(cmd: string[]): Promise<void> {
  const proc = Bun.spawn(cmd, {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  })
  if ((await proc.exited) !== 0) {
    throw new Error(`${cmd.join(" ")} failed.`)
  }
}

const { version: electronVersion } = (await Bun.file(
  Bun.resolveSync("electron/package.json", import.meta.dir),
).json()) as { version: string }
const { version } = (await Bun.file(join(root, "package.json")).json()) as {
  version: string
}

const started = performance.now()
await run(["bun", "run", "build"])
await run(["bun", join(desktop, "build.ts")])

await rm(out, { recursive: true, force: true })
await mkdir(join(stage, "runner"), { recursive: true })
await cp(join(root, "web", "dist"), join(stage, "web"), { recursive: true })
if (!values["no-runner"]) {
  const built = join(out, "runner-build")
  await run([
    "bun",
    join(root, "scripts", "build-runner.ts"),
    "--target",
    cpu,
    "--out",
    built,
  ])
  // build-runner names the binary by its CPU. The shell reads one name.
  await rename(
    join(built, `tiller-runner-darwin-${cpu}`),
    join(stage, "runner", "tiller-runner"),
  )
  await rm(built, { recursive: true, force: true })
}

// The Dock tile plug-in draws the chosen app icon while the app is closed.
const dockTile = await buildDockTile(stage, cpu)

/**
 * The files of desktop/ that the app needs: the bundles, package.json, the
 * template image of the menu bar item and the Dock tiles of the app icon.
 */
const KEEP = new Set([
  "package.json",
  "dist",
  "dist/main.js",
  "dist/preload.cjs",
  "assets",
  "assets/trayTemplate.png",
  "assets/trayTemplate@2x.png",
  "assets/dock",
  "assets/dock/dark-on-green.png",
  "assets/dock/green-on-dark.png",
  "assets/dock/white-on-dark.png",
])

const [app] = await packager({
  dir: desktop,
  out,
  name: APP_NAME,
  appBundleId: APP_ID,
  appVersion: version,
  electronVersion,
  platform: "darwin",
  arch: cpu,
  asar: true,
  // The bundles hold every module, and electron is a dev dependency.
  prune: false,
  overwrite: true,
  quiet: true,
  // The packager gives each path from the folder of desktop/, as `/dist/main.js`.
  ignore: (path) => {
    const rest = path.replace(/^\//, "")
    return rest !== "" && !KEEP.has(rest)
  },
  extraResource: [
    join(stage, "web"),
    ...(values["no-runner"] ? [] : [join(stage, "runner")]),
  ],
  protocols: [{ name: APP_NAME, schemes: [LINK_SCHEME] }],
  darwinDarkModeSupport: true,
  extendInfo: { NSDockTilePlugIn: DOCK_TILE_PLUGIN },
  // The icon of the bundle, for Finder, Launchpad and the Dock of a closed
  // app: the default tile of the app icon setting. Make it again with:
  //   mkdir icon.iconset; for s in 16 32 128 256 512; do
  //     rsvg-convert -w $s -h $s desktop/assets/dock/dark-on-green.svg -o icon.iconset/icon_${s}x${s}.png
  //     rsvg-convert -w $((s*2)) -h $((s*2)) desktop/assets/dock/dark-on-green.svg -o icon.iconset/icon_${s}x${s}@2x.png
  //   done; iconutil -c icns icon.iconset -o desktop/assets/icon.icns
  icon: join(desktop, "assets", "icon.icns"),
})
if (app === undefined) throw new Error("The packager made no app.")

const bundle = join(app, `${APP_NAME}.app`)
const plugIns = join(bundle, "Contents", "PlugIns")
await mkdir(plugIns, { recursive: true })
await cp(dockTile, join(plugIns, DOCK_TILE_PLUGIN), { recursive: true })
await rm(stage, { recursive: true, force: true })

if (values.sign === "adhoc") {
  await run(["codesign", "--force", "--deep", "--sign", "-", bundle])
}

const seconds = ((performance.now() - started) / 1000).toFixed(0)
console.log(`${bundle}\nbuilt in ${seconds}s`)
