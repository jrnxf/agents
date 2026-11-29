-- Up Migration
-- The kind of the failure of a failed run, so the UI can offer only the
-- retry that can pass. A run that failed with no valid result shows the last
-- text of the model as its message, and the error of the SDK as the detail.
-- Runs that failed before this migration have no kind.
ALTER TABLE runs
  ADD COLUMN failure_kind text CHECK (
    failure_kind IN ('start', 'init_tools', 'tool', 'result', 'process', 'platform')
  ),
  ADD COLUMN failure_detail text,
  ADD CONSTRAINT runs_failure_kind_only_when_failed CHECK (
    state = 'failed' OR (failure_kind IS NULL AND failure_detail IS NULL)
  );
