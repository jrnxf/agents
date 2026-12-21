// The one list of the features of the main process. A later issue adds its
// feature here, with the preload half in desktop/preload/index.ts.

import { alertsFeature } from "./alerts"
import { externalFeature } from "./external"
import { type Feature } from "./feature"
import { folderFeature } from "./folder"
import { themeFeature } from "./theme"
import { threadLinksFeature } from "./thread-links"
import { updateFeature } from "./update"
import { versionFeature } from "./version"

export const features: readonly Feature[] = [
  versionFeature,
  externalFeature,
  themeFeature,
  folderFeature,
  alertsFeature,
  updateFeature,
  threadLinksFeature,
]
