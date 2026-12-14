-- Up Migration
-- The spend cap of one run, in USD at API prices (retry from a workspace
-- spec 4.4). A ticket retry may raise it for its new run only. Null means
-- the cap of the agent (`limits.maxUsd`).
ALTER TABLE runs
  ADD COLUMN max_usd numeric(14, 6) CHECK (max_usd > 0);

-- Down Migration
ALTER TABLE runs DROP COLUMN max_usd;
