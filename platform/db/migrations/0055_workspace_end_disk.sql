-- Up Migration
-- The last size of the volume of a run, from the same disk watch as
-- peak_disk_bytes (M4 6.9). The watch measures each minute while the run
-- streams, so this is the size at most one minute before the run ended. A
-- kept workspace holds about this much until the sweeper removes it (ticket
-- loop spec 5.8, criterion 88). Null until the first measure, and on a row
-- from before this migration.
ALTER TABLE workspaces ADD COLUMN end_disk_bytes bigint;

-- Down Migration
ALTER TABLE workspaces DROP COLUMN end_disk_bytes;
