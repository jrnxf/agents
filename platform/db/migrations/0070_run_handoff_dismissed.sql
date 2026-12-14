-- Up Migration
-- When the owner dismissed the handoff offer of a passed run (findings spec
-- 5.9). A dismissed offer leaves "Waiting for you" on Home. The run page
-- still shows its button, so the owner can take it later.
ALTER TABLE runs
  ADD COLUMN handoff_dismissed_at timestamptz;

-- Down Migration
ALTER TABLE runs DROP COLUMN handoff_dismissed_at;
