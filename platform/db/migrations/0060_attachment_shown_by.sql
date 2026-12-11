-- Up Migration
-- A file that an agent showed to the owner with chat.show: the id of the
-- call. Null for a file of the owner. A shown file has its run from the
-- start, and it never goes to the model, so the limits of the uploads of the
-- owner do not count it.
ALTER TABLE attachments ADD COLUMN shown_by text;
ALTER TABLE attachments ADD CONSTRAINT attachments_shown_check
  CHECK (shown_by IS NULL OR (run_id IS NOT NULL AND steer_id IS NULL));

-- Down Migration
ALTER TABLE attachments DROP CONSTRAINT attachments_shown_check;
ALTER TABLE attachments DROP COLUMN shown_by;
