// The name, the app id and the link scheme of the app: placeholders until the
// task of the final name (decision 0014, item 7, and desktop shell spec
// 5.19). They hold only in local builds, which never leave the Mac. A rename
// changes this file, LINK_SCHEME in contract.ts and the label list of
// runner/launchd/plist.ts.

/** The name of the app: the `.app` folder, the menu and the Dock. */
export const APP_NAME = "tiller"

/**
 * The folder of the window data in `~/Library/Application Support`. Electron
 * names it after the app, but the data stays in the folder of the old name
 * until the move of the Mac install (the tiller identifiers spec, issue 04).
 */
export const DATA_FOLDER = "Agents"

/**
 * The bundle id. The same value as `APP_BUNDLE_ID` of runner/launchd/plist.ts,
 * which desktop/ may not import (the desktop wall of the lint plugin).
 */
export const APP_ID = "com.github.jrnxf.agents"

/**
 * The link scheme of spec 5.19. The constant lives in contract.ts, which the
 * web UI may import, so a rename changes it there.
 */
export { LINK_SCHEME } from "./contract"
