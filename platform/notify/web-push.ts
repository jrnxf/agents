// The Web Push channel (spec 5.12). The service signs each push with its
// VAPID key pair, web-push encrypts the payload (aes128gcm), and the push
// service of the browser vendor hands it to the phone.

import type { Agent } from "node:https"
import * as webpush from "web-push"

import type { Db } from "../db/pool"
import { listPushSubscriptions, removePushSubscription } from "../db/push"
import type { Notification, NotificationChannel } from "./channel"

export type VapidDetails = {
  publicKey: string
  privateKey: string
  /** A mailto: or https: URL. */
  subject: string
}

/**
 * The plaintext limit. The encrypted body adds 103 bytes (the 86 byte
 * header of aes128gcm, one padding byte, and the 16 byte tag), and the push
 * services take a body of 4096 bytes. So the encrypted payload is 4096 bytes
 * or less.
 */
export const maxPayloadBytes = 4096 - 103

// A push that the phone cannot take now waits at the push service for this
// long, then goes. An approval older than a day is not news.
const timeToLiveSeconds = 24 * 60 * 60
const timeoutMs = 15_000

const encoder = new TextEncoder()
const size = (text: string) => encoder.encode(text).length

// Cuts the text to fit `limit` bytes, at a code point, and marks the cut.
function cut(text: string, limit: number): string {
  if (size(text) <= limit) return text
  const points = [...text]
  while (points.length > 0 && size(`${points.join("")}…`) > limit) {
    points.pop()
  }
  return `${points.join("")}…`
}

/** The JSON payload of a notification, at most `maxPayloadBytes` bytes. */
export function buildPayload(notification: Notification): string {
  const { url } = notification
  let { title, body } = notification
  const measure = () => size(JSON.stringify({ title, body, url }))
  // The body gives way first, then the title. The URL stays whole, as a cut
  // URL opens the wrong page. The margin of 12 bytes covers JSON escapes
  // that the cut text may add.
  if (measure() > maxPayloadBytes) {
    const room =
      maxPayloadBytes - size(JSON.stringify({ title, body: "", url }))
    body = cut(body, Math.max(0, room - 12))
  }
  if (measure() > maxPayloadBytes) {
    const room =
      maxPayloadBytes - size(JSON.stringify({ title: "", body, url }))
    title = cut(title, Math.max(0, room - 12))
  }
  const payload = JSON.stringify({ title, body, url })
  if (size(payload) > maxPayloadBytes) {
    throw new Error("The notification URL is too long for a push payload.")
  }
  return payload
}

export function createWebPushChannel(options: {
  db: Db
  vapid: VapidDetails
  /** A custom https agent. The tests trust a self-signed certificate. */
  agent?: Agent
  log?: (line: string) => void
}): NotificationChannel {
  const { db, vapid } = options
  const log = options.log ?? ((line: string) => console.warn(line))
  return {
    name: "web-push",
    async send(notification) {
      const payload = buildPayload(notification)
      const subscriptions = await listPushSubscriptions(db)
      await Promise.all(
        subscriptions.map(async (subscription) => {
          try {
            await webpush.sendNotification(subscription, payload, {
              vapidDetails: vapid,
              TTL: timeToLiveSeconds,
              timeout: timeoutMs,
              agent: options.agent,
            })
          } catch (error) {
            // The push service says the subscription is over: the owner
            // removed the app or the permission.
            if (
              error instanceof webpush.WebPushError &&
              (error.statusCode === 404 || error.statusCode === 410)
            ) {
              await removePushSubscription(db, subscription.endpoint)
              return
            }
            // The endpoint and the keys stay out of the log.
            log(
              `A Web Push send failed: ${
                error instanceof webpush.WebPushError
                  ? `status ${error.statusCode}`
                  : error instanceof Error
                    ? error.message
                    : "unknown error"
              }`
            )
          }
        })
      )
    },
  }
}
