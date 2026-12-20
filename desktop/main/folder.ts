// chooseFolder() of the preload: the native folder dialog, as a sheet on
// the window. "Choose a folder" of the new thread page reads it.

import { dialog, type OpenDialogOptions } from "electron"

import { type Feature, type ShellContext } from "./feature"

const OPTIONS: OpenDialogOptions = {
  properties: ["openDirectory", "createDirectory"],
}

export async function chooseFolder(
  context: ShellContext,
): Promise<string | null> {
  const window = context.window()
  const picked = window
    ? await dialog.showOpenDialog(window, OPTIONS)
    : await dialog.showOpenDialog(OPTIONS)
  return picked.canceled ? null : (picked.filePaths[0] ?? null)
}

export const folderFeature: Feature = {
  name: "folder",
  handlers: { chooseFolder: (context) => chooseFolder(context) },
}
