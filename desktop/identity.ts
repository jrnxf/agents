// The name, the app id and the link scheme of the app: placeholders until the
// task of the final name (decision 0014, item 7, and desktop shell spec
// 5.19). They hold only in local builds, which never leave the Mac. A rename
// changes this file and the label list of runner/launchd/plist.ts.

/** The name of the app: the `.app` folder, the menu and the Dock. */
export const APP_NAME = "Agents"

/**
 * The bundle id. The same value as `APP_BUNDLE_ID` of runner/launchd/plist.ts,
 * which desktop/ may not import (the desktop wall of the lint plugin).
 */
export const APP_ID = "com.github.jrnxf.agents"

/** The link scheme of spec 5.19, in the `Info.plist` of the package. */
export const LINK_SCHEME = "agents"
