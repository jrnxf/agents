-- Up Migration
-- The group key of a run, from the `select` of a webhook trigger (M2 5.3).
ALTER TABLE runs ADD COLUMN group_key text;

-- At most one started run of an agent for each key. A claim that would make a
-- second one fails here, so two workers cannot both start. A waiting run has
-- started and not ended, so it keeps its key.
CREATE UNIQUE INDEX runs_group_key_idx ON runs (agent_id, group_key)
  WHERE group_key IS NOT NULL AND state IN ('running', 'waiting');
