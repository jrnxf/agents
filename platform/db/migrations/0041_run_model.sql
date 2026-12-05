-- Up Migration
-- The model and the effort of a run. Null on a run from before this
-- migration: it ran on the model of its agent, with no effort.
ALTER TABLE runs
  ADD COLUMN model text,
  ADD COLUMN effort text
    CHECK (effort IN ('low', 'medium', 'high', 'xhigh', 'max'));
