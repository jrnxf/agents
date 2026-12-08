-- Up Migration
-- The highest size of the volume of a run, from the disk watch of M4 6.9,
-- which measures it each minute while the run streams. The ticket loop pilot
-- records it for each ticket (ticket loop spec 5.8, criterion 88). Null until
-- the first measure, and on a row from before this migration.
ALTER TABLE workspaces ADD COLUMN peak_disk_bytes bigint;

-- Down Migration
ALTER TABLE workspaces DROP COLUMN peak_disk_bytes;
