// openExternal(url) of the preload. It goes through the same check as a
// navigation and a new window (links.ts).

import { type Feature } from "./feature"
import { openOutside } from "./links"

export const externalFeature: Feature = {
  name: "external",
  handlers: { openExternal: (_context, url) => openOutside(url) },
}
