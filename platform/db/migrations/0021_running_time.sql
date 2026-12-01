-- Up Migration
-- The time that a run spent in `running`, summed over its streams (M4 6.9).
-- The executor fails a run whose sum passes the time limit of its agent. A
-- wait for an answer adds nothing.
ALTER TABLE runs
  ADD COLUMN running_ms bigint NOT NULL DEFAULT 0
    CHECK (running_ms >= 0);
