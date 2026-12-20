// The one list of the features of the main process. A later issue adds its
// feature here, with the preload half in desktop/preload/index.ts.

import { externalFeature } from "./external"
import { type Feature } from "./feature"
import { folderFeature } from "./folder"
import { runnerLoadsFeature } from "./runner-loads"
import { themeFeature } from "./theme"
import { versionFeature } from "./version"

export const features: readonly Feature[] = [
  versionFeature,
  externalFeature,
  themeFeature,
  folderFeature,
  runnerLoadsFeature,
]
