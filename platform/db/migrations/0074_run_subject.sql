-- Up Migration
-- What a webhook run is about, from the select of its agent: a repository,
-- and its branch or pull request. The thread list shows it for a run with
-- no workspace (needs-you sidebar, decision 4).
ALTER TABLE runs
  ADD COLUMN subject_repository text,
  ADD COLUMN subject_branch text,
  ADD COLUMN subject_pull_request integer;

-- Down Migration
ALTER TABLE runs
  DROP COLUMN subject_repository,
  DROP COLUMN subject_branch,
  DROP COLUMN subject_pull_request;
