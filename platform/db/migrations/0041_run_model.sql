-- Up Migration
-- The model and the effort of a run. A null model: the run picked none and
-- uses the model of its agent. A null effort: the run sends none.
ALTER TABLE runs
  ADD COLUMN model text,
  ADD COLUMN effort text
    CHECK (effort IN ('low', 'medium', 'high', 'xhigh', 'max'));
