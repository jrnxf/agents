// The act of a reminder (automations spec 5.6). It works in the transaction
// of its fire, and puts its command in the mailbox with `storeFromServiceIn`
// of platform/hub/mailbox.ts.

import type { AutomationAct } from "../triggers/automation"

export const actReminder: AutomationAct = () =>
  Promise.resolve({
    kind: "refused",
    code: "not_built",
    message: "This version of tiller cannot send a reminder yet.",
  })
