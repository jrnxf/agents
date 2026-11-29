-- Up Migration
-- Who wrote the value of a key last: the owner (the UI or the store command)
-- or the agent (the kv.set tool). The UI warns the owner before an edit of a
-- key that the agent writes, because its next run can replace the value.
-- Rows from before this migration have no writer, and the UI shows no note.
ALTER TABLE agent_store
  ADD COLUMN written_by text CHECK (written_by IN ('owner', 'agent'));
