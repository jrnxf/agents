-- Up Migration
-- The Web Push subscriptions of the owner's devices (spec 5.12). The browser
-- gives one endpoint for each device. The service deletes a row when the push
-- service answers 404 or 410 for it.
CREATE TABLE push_subscriptions (
  endpoint text PRIMARY KEY,
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
