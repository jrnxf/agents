-- Up Migration
-- When a pull request merged or closed, from the GitHub read (run outcomes
-- spec 5.1). A sweep reads each pull request of a run that is not final, so
-- these columns are a record of outcomes, not only a cache.
ALTER TABLE pull_request_states
  ADD COLUMN merged_at timestamptz,
  ADD COLUMN closed_at timestamptz;

-- Down Migration
ALTER TABLE pull_request_states
  DROP COLUMN closed_at,
  DROP COLUMN merged_at;
