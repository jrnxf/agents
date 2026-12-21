// The one list of the features of the main process. A later issue adds its
// feature here, with the preload half in desktop/preload/index.ts.

import { alertsFeature } from "./alerts"
import { externalFeature } from "./external"
import { type Feature } from "./feature"
import { folderFeature } from "./folder"
import { goFeature } from "./go"
import { menusFeature } from "./menus"
import { runnerFeature } from "./runner"
import { themeFeature } from "./theme"
import { updateFeature } from "./update"
import { versionFeature } from "./version"

export const features: readonly Feature[] = [
  versionFeature,
  externalFeature,
  themeFeature,
  folderFeature,
  alertsFeature,
  runnerFeature,
  updateFeature,
  goFeature,
  menusFeature,
]
