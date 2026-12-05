-- Up Migration
-- The issue that the pull request of a run closes (M4 6.13). Only the issue
-- label trigger sets it, and a retry or a follow-up keeps it. 0046 is taken
-- by the attachments branch.
ALTER TABLE runs ADD COLUMN issue_number integer CHECK (issue_number > 0);

-- Down Migration
ALTER TABLE runs DROP COLUMN issue_number;
