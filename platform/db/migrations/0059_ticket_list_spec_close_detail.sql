-- Up Migration
-- More about the spec close of a list (migration 0057), for the console.
-- `spec_closed_at`: when the service closed the spec issue. Null while the
-- spec is open, and for a spec that the service did not close.
-- `spec_close_failure`: why the last write failed. `denied` (GitHub answered
-- 403: the App lacks the permission, so the owner must act) or `failed`
-- (another failure, which the next tick tries again). Null when no write
-- failed.
ALTER TABLE ticket_lists
  ADD COLUMN spec_closed_at timestamptz,
  ADD COLUMN spec_close_failure text
    CHECK (spec_close_failure IN ('denied', 'failed'));

-- Down Migration
ALTER TABLE ticket_lists
  DROP COLUMN spec_close_failure,
  DROP COLUMN spec_closed_at;
