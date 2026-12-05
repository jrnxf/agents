-- Up Migration
-- The session of `claude` in the sandbox of a run (M4 6.5). Its files are in
-- the volume, so the row of the volume keeps its id. Null until the first
-- system:init of the run, and for an agent whose `claude` runs on the host.
ALTER TABLE workspaces ADD COLUMN session_id text;
