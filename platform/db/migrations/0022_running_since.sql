-- Up Migration
-- The start of the stream of a run that runs now (M4 6.9). The executor sets
-- it when a stream begins and clears it when it adds the time of the stream
-- to running_ms. A crash leaves it set, and the recovery adds the time from
-- it to the last event of the run, so a crash does not reset the time limit.
ALTER TABLE runs ADD COLUMN running_since timestamptz;
