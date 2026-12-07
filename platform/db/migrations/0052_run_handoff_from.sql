-- Up Migration
-- The run whose suggestion the owner started this run from (M4 6.16). The
-- handoff form names it, the route checks that it offers a handoff to the
-- agent of the new run, and the prompt of the new run names it, so the
-- request of the owner and the suggestion of an agent stay apart. A retry
-- keeps it.
ALTER TABLE runs
  ADD COLUMN handoff_from uuid REFERENCES runs (id) ON DELETE SET NULL;

-- A delete of a run sets this column to null in each run that names it.
CREATE INDEX runs_handoff_from_idx ON runs (handoff_from)
  WHERE handoff_from IS NOT NULL;

-- Down Migration
DROP INDEX runs_handoff_from_idx;
ALTER TABLE runs DROP COLUMN handoff_from;
