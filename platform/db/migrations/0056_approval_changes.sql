-- Up Migration
-- The review of a card (the pr.open file review). A tool can attach the
-- changed files of its call to its card, with a patch for each file, and
-- `pr.open` names its pull request.
--
-- The approval row keeps the pull request and the counts, which the card
-- shows at once. The patches can be large, so they are in their own table,
-- and only GET /api/approvals/:id/changes reads them.
ALTER TABLE approvals
  ADD COLUMN pull_request json,
  ADD COLUMN changes json;

CREATE TABLE approval_changes (
  approval_id uuid PRIMARY KEY REFERENCES approvals (id) ON DELETE CASCADE,
  -- One entry for each changed file, in the order of the paths.
  files json NOT NULL
);

-- Down Migration
DROP TABLE approval_changes;
ALTER TABLE approvals DROP COLUMN changes, DROP COLUMN pull_request;
