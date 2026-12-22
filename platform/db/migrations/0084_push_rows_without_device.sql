-- Up Migration
-- A push row from before sign-in names no device (migration 0081), so no
-- removal of a device can delete it, and a phone lost before the upgrade
-- would keep each push. The rows go. A signed-in browser posts its
-- subscription again on each page load, so its row comes back with its
-- device. Since sign-in, each new row names the device that sent it.
DELETE FROM push_subscriptions WHERE device_id IS NULL;

-- Down Migration
-- The deleted rows do not come back. Each browser posts its row again.
