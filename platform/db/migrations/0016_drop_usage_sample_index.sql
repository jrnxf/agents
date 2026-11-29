-- Up Migration
-- The newest sample of each window is read through
-- run_events_usage_window_idx (0013). The index of 0009 serves no query
-- now. It only costs a write for each sample event.
DROP INDEX run_events_usage_sample_idx;
