// web-push 4.0.0 ships no types. This is the part that the service uses.
declare module "web-push" {
  import type { Agent } from "node:https"

  export type PushSubscription = {
    endpoint: string
    keys: { p256dh: string; auth: string }
  }
  export type SendOptions = {
    vapidDetails?: { subject: string; publicKey: string; privateKey: string }
    TTL?: number
    urgency?: "very-low" | "low" | "normal" | "high"
    timeout?: number
    agent?: Agent
  }
  export class WebPushError extends Error {
    statusCode: number
    headers: Record<string, string>
    body: string
    endpoint: string
  }
  export function generateVAPIDKeys(): {
    publicKey: string
    privateKey: string
  }
  export function sendNotification(
    subscription: PushSubscription,
    payload?: string | Buffer | null,
    options?: SendOptions,
  ): Promise<{
    statusCode: number
    body: string
    headers: Record<string, string>
  }>
}
