// The permission handlers of the default session (desktop shell spec,
// section 5.3). With no handler, Electron approves each request of a page,
// `media` and `openExternal` among them. The one permission the web UI needs
// is the clipboard write of its copy buttons, from the main frame of the app
// origin. Each other permission, `clipboard-read` too, is denied. The alerts
// need none: they go through the Electron `Notification` of the main process.

import { type Session } from "electron"

import { isAppUrl } from "./scheme"

const ALLOWED = "clipboard-sanitized-write"

/** True when a permission may be given to this frame. */
export function allows(
  permission: string,
  url: string | undefined,
  isMainFrame: boolean,
): boolean {
  return permission === ALLOWED && isMainFrame && isAppUrl(url ?? "")
}

export function lockPermissions(session: Session): void {
  session.setPermissionRequestHandler(
    (_contents, permission, done, details) => {
      done(allows(permission, details.requestingUrl, details.isMainFrame))
    },
  )
  session.setPermissionCheckHandler(
    (_contents, permission, requestingOrigin, details) =>
      allows(permission, requestingOrigin, details.isMainFrame),
  )
}
