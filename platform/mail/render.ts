import { render } from "@react-email/components"

import type { ReactElement } from "react"

/** The HTML of a mail, from its React Email element. */
export function renderMailHtml(element: ReactElement): Promise<string> {
  return render(element)
}

/**
 * The full link to a run in the UI. It matches the route of the run view and
 * the link of a push.
 */
export function runLink(publicOrigin: string, runId: string): string {
  return `${publicOrigin}/runs/${encodeURIComponent(runId)}`
}
