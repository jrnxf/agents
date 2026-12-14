-- Up Migration
-- The check state of the pull request of a claim at `pr_open`, from the last
-- tick that read it: running, failed, conflict, ready or unknown. Null until
-- a tick reads it. The home screen colors the pull request mark with it.
ALTER TABLE ticket_claims
  ADD COLUMN pr_checks text
    CHECK (pr_checks IN ('running', 'failed', 'conflict', 'ready', 'unknown'));

-- Down Migration
ALTER TABLE ticket_claims DROP COLUMN pr_checks;
