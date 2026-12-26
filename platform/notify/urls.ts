/** The page of an approval, of a run and of a thread. The routes of web/src/router.tsx. */
export const approvalUrl = (runId: string) => `/approve/${runId}`
export const runUrl = (runId: string) => `/runs/${runId}`
export const threadUrl = (threadId: string) => `/threads/${threadId}`
/** The detail view of an automation. */
export const automationUrl = (id: string) => `/automations/${id}`
