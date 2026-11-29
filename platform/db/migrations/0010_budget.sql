-- Up Migration
-- Budget approvals (spec 5.10).
--
-- A run at its budget, or at the global ceiling, stops at its next step and
-- asks the owner. A run that the plan rejected waits until the window
-- resets. Both reuse the approvals of spec 5.7, so a budget wait shows as a
-- card, takes an answer, ends with its run and survives a restart like any
-- other wait.

ALTER TABLE approvals DROP CONSTRAINT approvals_kind_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_kind_check
  CHECK (kind IN ('call', 'rerun', 'budget'));

-- The time at which the service answers the approval by itself: the reset
-- time of the plan window after a rejection. Null for an approval that only
-- the owner answers.
ALTER TABLE approvals ADD COLUMN resume_at timestamptz;

CREATE INDEX approvals_resume_at_idx ON approvals (resume_at)
  WHERE state = 'pending' AND resume_at IS NOT NULL;
