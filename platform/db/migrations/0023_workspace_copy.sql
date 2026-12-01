-- Up Migration
-- True while the volume of a retry from the failed step is a copy that has
-- not ended (M4 6.5). The row comes before the copy, so the sweeper leaves the
-- volume. A crash or a stop during the copy leaves the flag set, and the next
-- start makes the copy again from the start.
ALTER TABLE workspaces
  ADD COLUMN copy_pending boolean NOT NULL DEFAULT false;
