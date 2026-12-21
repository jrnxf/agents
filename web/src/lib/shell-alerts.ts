// The alerts and the Dock badge of the desktop shell (desktop shell spec
// 5.18, issue 12). The window decides: it reads the alert events of the
// thread list, keeps the ones that should show, and asks the main process to
// show them through the preload. It sends the needs-you set for the Dock
// badge on each change, and opens the path of a clicked alert. A closed
// window is hidden, not gone, so this keeps running with no window in view.
import {
  makeAlertWatch,
  needsYouOf,
  type ThreadAlert,
  type ThreadList,
} from "@jrnxf/agents/chat/client"

import { appThreadList } from "../api/thread-sources"

import type { ShellApi } from "../../../desktop/contract"

/** Where the owner is now. */
export type AlertPlace = {
  /** The window has the focus: the app is in front. */
  focused: boolean
  /** The id of the thread that the window shows, or null. */
  openThread: string | null
}

/**
 * The defaults of 2026-12-20 (spec 5.18). A thread that starts to need you
 * alerts unless the owner reads it now. A turn end alerts only when the app
 * is not in front. The switches of issue 10 change both later.
 */
export function shouldAlert(alert: ThreadAlert, place: AlertPlace): boolean {
  if (alert.kind === "turn-end") return !place.focused
  return !(place.focused && place.openThread === alert.thread)
}

const THREAD_PATH = /^\/threads\/([^/]+)\/?$/

/** The thread of a path of the web UI, or null. `/threads/new` is none. */
export function threadOfPath(pathname: string): string | null {
  const id = THREAD_PATH.exec(pathname)?.[1]
  if (id === undefined || id === "new") return null
  try {
    return decodeURIComponent(id)
  } catch {
    return null
  }
}

type AlertShell = Pick<ShellApi, "notify" | "setNeedsYou" | "onGo">

function warn(what: string) {
  return (error: unknown) => {
    console.warn(`[alerts] ${what}: ${String(error)}`)
  }
}

/** Follows the list until the returned function runs. */
export function followAlerts(
  list: ThreadList,
  shell: AlertShell,
  window: {
    place(): AlertPlace
    go(path: string): void
  },
): () => void {
  const watch = makeAlertWatch()
  let sent: string | null = null
  const update = () => {
    const snapshot = list.snapshot()
    const alerts = watch(snapshot)
    if (alerts.length > 0) {
      const place = window.place()
      for (const alert of alerts) {
        if (!shouldAlert(alert, place)) continue
        const { thread, title, line } = alert
        shell.notify({ thread, title, line }).catch(warn("no alert"))
      }
    }
    const needsYou = needsYouOf(snapshot)
    const key = JSON.stringify(needsYou)
    if (key === sent) return
    sent = key
    shell.setNeedsYou(needsYou).catch(warn("no badge"))
  }
  const stopList = list.subscribe(update)
  update()
  const stopGo = shell.onGo((path) => window.go(path))
  return () => {
    stopList()
    stopGo()
  }
}

/** Starts the alerts of the window, with the router of the app. */
export async function startShellAlerts(
  shell: AlertShell,
  router: {
    state: { location: { pathname: string } }
    navigate(options: { href: string }): Promise<void>
  },
): Promise<void> {
  const list = await appThreadList()
  followAlerts(list, shell, {
    place: () => ({
      focused: document.hasFocus(),
      openThread: threadOfPath(router.state.location.pathname),
    }),
    go: (path) => {
      router.navigate({ href: path }).catch(warn("no path"))
    },
  })
}
