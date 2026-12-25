// The name, the app id and the link scheme of the app (the tiller identifiers
// spec, section 5.5). A rename changes this file, LINK_SCHEME in
// chat/protocol/link-scheme.ts and the label list of runner/launchd/plist.ts.

/** The name of the app: the `.app` folder, the menu and the Dock. */
export const APP_NAME = "tiller"

/**
 * The folder of the window data in `~/Library/Application Support`. Earlier
 * builds used the folder of the old name. No code moves it: the move of the
 * Mac install is a step by hand (the tiller identifiers spec, issue 04).
 */
export const DATA_FOLDER = "tiller"

/**
 * The bundle id. The same value as `APP_BUNDLE_ID` of runner/launchd/plist.ts,
 * which desktop/ may not import (the desktop wall of the lint plugin).
 */
export const APP_ID = "co.jrnxf.tiller"

/**
 * The link scheme of spec 5.19. The constant lives in
 * chat/protocol/link-scheme.ts, which the web UI may import, so a rename
 * changes it there.
 */
export { LINK_SCHEME } from "./contract"
