-- Up Migration
-- The facts of the spec close of a list (migration 0057). The service
-- stores each GitHub write when it happens, and decides who closed a spec
-- from these facts alone.
-- `spec_comment_posted_at`: when the comment of the service was on the
-- spec (the write went through, or a read found its marker).
-- `spec_close_sent_at`: when the service last sent the close request. It is
-- stored before the request goes out.
-- `spec_closed_at`: when the service closed the spec. Null while the spec is
-- open, and for a spec that the service did not close.
-- `spec_read_failed_at`: when a read of the spec started to fail. Null
-- once a read goes through. It is apart from the note and the failure, so a
-- read that fails does not hide a refusal.
-- `spec_close_failure`: why the last write failed. `denied` (GitHub answered
-- 403: the App lacks the permission, so the owner must act) or `failed`
-- (another failure, which the next tick tries again). Null when the last
-- write did not fail, or its answer is not known yet.
ALTER TABLE ticket_lists
  ADD COLUMN spec_comment_posted_at timestamptz,
  ADD COLUMN spec_close_sent_at timestamptz,
  ADD COLUMN spec_closed_at timestamptz,
  ADD COLUMN spec_read_failed_at timestamptz,
  ADD COLUMN spec_close_failure text
    CHECK (spec_close_failure IN ('denied', 'failed'));

-- The rows from before: `commented` means the comment is on the spec.
-- `blocked`, and `commented` with the permission note, were refused (403).
-- No row gets a close request, so none is credited to the service.
UPDATE ticket_lists
  SET spec_comment_posted_at = coalesce(closed_at, now())
  WHERE spec_close_state = 'commented';
UPDATE ticket_lists
  SET spec_close_failure = 'denied'
  WHERE spec_close_state = 'blocked'
    OR (spec_close_state = 'commented'
      AND spec_close_note LIKE 'The App needs Issues (write)%');

-- Down Migration
ALTER TABLE ticket_lists
  DROP COLUMN spec_close_failure,
  DROP COLUMN spec_read_failed_at,
  DROP COLUMN spec_closed_at,
  DROP COLUMN spec_close_sent_at,
  DROP COLUMN spec_comment_posted_at;
