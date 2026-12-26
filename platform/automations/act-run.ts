// The act of an automation that runs an agent (automations spec 5.4). It
// works in the transaction of its fire, and puts each command in the mailbox
// with `storeFromServiceIn` of platform/hub/mailbox.ts.

import type { AutomationAct } from "../triggers/automation"

export const actRun: AutomationAct = () =>
  Promise.resolve({
    kind: "refused",
    code: "not_built",
    message: "This version of tiller cannot run an automation yet.",
  })
