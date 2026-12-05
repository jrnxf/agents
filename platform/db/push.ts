// The queries of the Web Push subscriptions (spec 5.12).

import { asc, eq, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { pushSubscriptions } from "./schema"

export type PushSubscriptionRecord = {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

/** Stores a subscription. The same endpoint again replaces its keys. */
export async function addPushSubscription(
  db: Db,
  subscription: PushSubscriptionRecord
): Promise<void> {
  await run(
    db.orm
      .insert(pushSubscriptions)
      .values({
        endpoint: subscription.endpoint,
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
      })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: {
          p256dh: sql`excluded.p256dh`,
          auth: sql`excluded.auth`,
        },
      })
  )
}

/** Removes a subscription. Returns true when there was one. */
export async function removePushSubscription(
  db: Db,
  endpoint: string
): Promise<boolean> {
  const rows = await run(
    db.orm
      .delete(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, endpoint))
      .returning({ endpoint: pushSubscriptions.endpoint })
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
  const rows = await run(
    db.orm
      .select({
        endpoint: pushSubscriptions.endpoint,
        p256dh: pushSubscriptions.p256dh,
        auth: pushSubscriptions.auth,
      })
      .from(pushSubscriptions)
      .orderBy(asc(pushSubscriptions.createdAt))
  )
  return rows.map((row) => ({
    endpoint: row.endpoint,
    keys: { p256dh: row.p256dh, auth: row.auth },
  }))
}
