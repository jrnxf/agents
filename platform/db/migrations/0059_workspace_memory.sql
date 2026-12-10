-- Up Migration
-- The memory record of the sandbox of a run, read from the control group of
-- its container before the container stops or goes. peak_memory_bytes is
-- the highest memory.peak of each life of the container. memory_kills adds
-- the oom_kill counts of memory.events: each process that the kernel killed
-- at the memory limit, also a command that left claude alive.
-- memory_limit_bytes is memory.max at the last read. Null until the first
-- read, and on a row from before this migration.
ALTER TABLE workspaces ADD COLUMN peak_memory_bytes bigint;
ALTER TABLE workspaces ADD COLUMN memory_limit_bytes bigint;
ALTER TABLE workspaces ADD COLUMN memory_kills integer;

-- Down Migration
ALTER TABLE workspaces DROP COLUMN memory_kills;
ALTER TABLE workspaces DROP COLUMN memory_limit_bytes;
ALTER TABLE workspaces DROP COLUMN peak_memory_bytes;
