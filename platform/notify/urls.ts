/** The page of an approval, and of a run. The routes of web/src/router.tsx. */
export const approvalUrl = (runId: string) => `/approve/${runId}`
export const runUrl = (runId: string) => `/runs/${runId}`

const runPage = /^\/(?:runs|approve)\/([^/?#]+)/

/** The run of a URL from `runUrl` or `approvalUrl`. Null for any other page. */
export function runIdOfUrl(url: string): string | null {
  return runPage.exec(url)?.[1] ?? null
}
