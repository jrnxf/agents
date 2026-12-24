// Builds the Dock tile plug-in of desktop/dock-tile (desktop shell spec
// 5.25) for package.ts: a bundle with the compiled DockTile.m and the PNG of
// each tile. The Dock loads it from Contents/PlugIns of the app, through
// the NSDockTilePlugIn key of the Info.plist of the app.

import { cp, mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { APP_ICONS, DEFAULT_APP_ICON } from "../contract"
import { APP_ID } from "../identity"

/** The folder name of the plug-in in Contents/PlugIns. */
export const DOCK_TILE_PLUGIN = "DockTile.docktileplugin"

const EXECUTABLE = "DockTile"

const desktop = join(import.meta.dir, "..")

/** A C string literal for a `-D` define. */
function quote(value: string): string {
  return `"${value}"`
}

function plist(entries: Record<string, string>): string {
  const body = Object.entries(entries)
    .map(([key, value]) => `\t<key>${key}</key>\n\t<string>${value}</string>`)
    .join("\n")
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
</dict>
</plist>
`
}

/** Builds the plug-in into `out` for the CPU `cpu`, and returns its path. */
export async function buildDockTile(
  out: string,
  cpu: "arm64" | "x64",
): Promise<string> {
  const bundle = join(out, DOCK_TILE_PLUGIN)
  const contents = join(bundle, "Contents")
  await mkdir(join(contents, "MacOS"), { recursive: true })
  await mkdir(join(contents, "Resources"), { recursive: true })

  const proc = Bun.spawn(
    [
      "clang",
      "-bundle",
      "-fobjc-arc",
      "-O2",
      "-arch",
      cpu === "x64" ? "x86_64" : "arm64",
      "-mmacosx-version-min=12.0",
      "-framework",
      "AppKit",
      `-DAPP_ID=${quote(APP_ID)}`,
      `-DAPP_ICONS=${APP_ICONS.map((icon) => `@${quote(icon)}`).join(",")}`,
      `-DDEFAULT_APP_ICON=${quote(DEFAULT_APP_ICON)}`,
      join(desktop, "dock-tile", "DockTile.m"),
      "-o",
      join(contents, "MacOS", EXECUTABLE),
    ],
    { stdout: "inherit", stderr: "inherit" },
  )
  if ((await proc.exited) !== 0) {
    throw new Error("The build of the Dock tile plug-in failed.")
  }

  for (const icon of APP_ICONS) {
    await cp(
      join(desktop, "assets", "dock", `${icon}.png`),
      join(contents, "Resources", `${icon}.png`),
    )
  }
  await writeFile(
    join(contents, "Info.plist"),
    plist({
      CFBundleIdentifier: `${APP_ID}.dock-tile`,
      CFBundleName: "DockTile",
      CFBundleExecutable: EXECUTABLE,
      CFBundlePackageType: "BNDL",
      CFBundleInfoDictionaryVersion: "6.0",
      NSPrincipalClass: "TillerDockTile",
    }),
  )
  // The linker signs the binary only. The Dock loaded the plug-in once the
  // bundle had a signature that seals its Info.plist and its tiles.
  const sign = Bun.spawn(["codesign", "--force", "--sign", "-", bundle], {
    stdout: "inherit",
    stderr: "inherit",
  })
  if ((await sign.exited) !== 0) {
    throw new Error("The signature of the Dock tile plug-in failed.")
  }
  return bundle
}
