-- Up Migration
-- What a passed run gives to the start form of another agent (M4 6.14):
-- the task, and the repository it is about. Only a run whose result has a
-- handoff sets them. 0046 to 0049 are taken by the attachments, the pull
-- request update and the issue label trigger.
ALTER TABLE runs
  ADD COLUMN handoff_task text,
  ADD COLUMN handoff_repository text,
  ADD CONSTRAINT runs_handoff_repository_needs_task
    CHECK (handoff_repository IS NULL OR handoff_task IS NOT NULL);

-- Down Migration
ALTER TABLE runs
  DROP CONSTRAINT runs_handoff_repository_needs_task,
  DROP COLUMN handoff_repository,
  DROP COLUMN handoff_task;
