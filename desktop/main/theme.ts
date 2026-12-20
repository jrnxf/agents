// The theme copy (desktop shell spec, section 5.20). The theme lives in the
// localStorage of the window, which the main process cannot read before the
// window exists. So the main process keeps a copy in a file of its own. At
// start it reads the copy, sets `nativeTheme.themeSource`, and gives the
// window the `--page` color of the scheme, so no white flash shows before the
// web UI paints. The window writes the copy on each change, through
// setTheme() of the preload.

import { nativeTheme } from "electron"
import { readFileSync } from "node:fs"
import { rename, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { type Theme } from "../contract"
import { type Feature, type ShellContext } from "./feature"

const FILE = "theme.json"

// `--page` of the Graphite tokens: oklch(0.975 0 0) and oklch(0.115 0 0),
// in sRGB.
export const PAGE_COLOR = { light: "#f7f7f7", dark: "#050505" } as const

/** The page color of the scheme that shows now. */
function pageColor(): string {
  return nativeTheme.shouldUseDarkColors ? PAGE_COLOR.dark : PAGE_COLOR.light
}

export function isTheme(value: unknown): value is Theme {
  return value === "system" || value === "light" || value === "dark"
}

/** The theme copy, or `system` when there is none. */
export function readTheme(dataDir: string): Theme {
  try {
    const held = (
      JSON.parse(readFileSync(join(dataDir, FILE), "utf8")) as {
        theme?: unknown
      }
    ).theme
    return isTheme(held) ? held : "system"
  } catch {
    return "system"
  }
}

/** Sets the theme of the menus and the title area. Gives the page color. */
export function applyTheme(theme: Theme): string {
  nativeTheme.themeSource = theme
  return pageColor()
}

// The writes go one after another through one chain, so two quick changes
// cannot land out of order. Each write goes to a temp file first and then
// takes the place of the copy, so a crash mid-write leaves the old copy
// whole.
let writes: Promise<void> = Promise.resolve()

function writeTheme(dataDir: string, theme: Theme): Promise<void> {
  const file = join(dataDir, FILE)
  const temp = `${file}.tmp`
  const write = writes.then(async () => {
    await writeFile(temp, JSON.stringify({ theme }))
    await rename(temp, file)
  })
  // A failed write must not stop the next one.
  writes = write.catch(() => undefined)
  return write
}

async function setTheme(context: ShellContext, theme: unknown): Promise<void> {
  if (!isTheme(theme)) throw new Error("A theme is system, light or dark.")
  context.window()?.setBackgroundColor(applyTheme(theme))
  await writeTheme(context.dataDir, theme)
}

export const themeFeature: Feature = {
  name: "theme",
  handlers: { setTheme },
  start(context) {
    // The system scheme can change while the app runs.
    nativeTheme.on("updated", () => {
      context.window()?.setBackgroundColor(pageColor())
    })
  },
}
