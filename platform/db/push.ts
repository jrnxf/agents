// The queries of the Web Push subscriptions (spec 5.12).

import type { Db } from "./pool"

export type PushSubscriptionRecord = {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

/** Stores a subscription. The same endpoint again replaces its keys. */
export async function addPushSubscription(
  db: Db,
  subscription: PushSubscriptionRecord
): Promise<void> {
  await db.query(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth)
     VALUES ($1, $2, $3)
     ON CONFLICT (endpoint)
     DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
    [subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth]
  )
}

/** Removes a subscription. Returns true when there was one. */
export async function removePushSubscription(
  db: Db,
  endpoint: string
): Promise<boolean> {
  const rows = await db.query(
    "DELETE FROM push_subscriptions WHERE endpoint = $1 RETURNING endpoint",
    [endpoint]
  )
  return rows.length > 0
}

export async function countPushSubscriptions(db: Db): Promise<number> {
  const rows = await db.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM push_subscriptions"
  )
  return rows[0]?.count ?? 0
}

export async function listPushSubscriptions(
  db: Db
): Promise<PushSubscriptionRecord[]> {
  const rows = await db.query<{
    endpoint: string
    p256dh: string
    auth: string
  }>(
    "SELECT endpoint, p256dh, auth FROM push_subscriptions ORDER BY created_at"
  )
  return rows.map((row) => ({
    endpoint: row.endpoint,
    keys: { p256dh: row.p256dh, auth: row.auth },
  }))
}
