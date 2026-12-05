// The Drizzle schema of the tables that the queries in platform/db/ use.
//
// The SQL files in migrations/ own the tables. This file only describes them
// for the query builder, and nothing makes a migration from it. It started as
// the output of `drizzle-kit pull` on a migrated database, with two changes:
// a timestamp maps to a Date, as the `pg` driver gives it, and a property has
// the name of its column. schema.test.ts fails when a column or a primary key differs.
//
// A table comes here when its queries move to Drizzle.

import { pgTable, text, timestamp } from "drizzle-orm/pg-core"

/** The Web Push subscriptions of the owner's devices (spec 5.12). */
export const pushSubscriptions = pgTable("push_subscriptions", {
  endpoint: text("endpoint").primaryKey(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
})
