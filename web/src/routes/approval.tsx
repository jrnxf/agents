import { PhoneApproval } from "@/components/phone-approval"

/**
 * The phone approval screen. The push link of spec 6 lands here, outside the
 * sidebar layout.
 */
export function ApprovalPage({ runId }: { runId: string }) {
  // The stream keeps its state, so a new run id needs a new component.
  return <PhoneApproval key={runId} runId={runId} />
}
