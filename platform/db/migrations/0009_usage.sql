-- Up Migration
-- Usage samples and the run cost of the budget (spec 5.10).
--
-- A sample is one window of one rate_limit_event. The mapper already makes a
-- `rate_limit.sample` event for each window (the typed utilization first,
-- unifiedWindows second, check C2), and the executor writes it to the event
-- log in the same step as every other event. So the event log is the one
-- store of the samples, and this view reads them as rows. A copy in a second
-- table could miss a sample that the log holds, or the reverse.
--
-- Left out on purpose: the experimental usage call of the SDK. It needs a
-- live `claude` process, check C2 saw it return an old copy for up to 2.5
-- minutes and a reduced answer 2 times, and check C3 (risk R1) has not shown
-- that a setup token can read it. A later source gets its own table, and this
-- view becomes a union.

CREATE VIEW usage_samples AS
SELECT
  run_id,
  seq,
  -- Null when the event named no window.
  event->>'window' AS window_name,
  -- A fraction from 0 to 1, as the event gives it. Null when it held none.
  (event->>'utilization')::double precision AS utilization,
  to_timestamp((event->>'resetsAt')::double precision) AS resets_at,
  event->>'status' AS status,
  created_at AS sampled_at
FROM run_events
WHERE type = 'rate_limit.sample';

-- The Usage screen and the budget read the newest samples.
CREATE INDEX run_events_usage_sample_idx ON run_events (created_at DESC, run_id, seq)
  WHERE type = 'rate_limit.sample';

-- The run cost stays in runs.cost_usd (0003_runs.sql), with no second copy.
COMMENT ON COLUMN runs.cost_usd IS
  'The total_cost_usd of the run, as the SDK reports it. The SDK calls it a client-side estimate (risk R8). The budget of spec 5.10 sums it.';
