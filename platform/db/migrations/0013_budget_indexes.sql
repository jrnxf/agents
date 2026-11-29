-- Up Migration
-- Indexes for the reads of the budget (spec 5.10), which run at each tool
-- call of a live run.

-- The cost sums count a run in the period where it ended, and a run that
-- has not ended (ended_at IS NULL) in the current one. INCLUDE lets the sum
-- read the cost from the index alone.
CREATE INDEX runs_pool_ended_idx ON runs (pool, ended_at) INCLUDE (cost_usd);

-- The newest sample of each plan window: DISTINCT ON the window name, newest
-- first. The window name is a field of the event, so the index holds it as
-- an expression, with the order that the query asks for.
CREATE INDEX run_events_usage_window_idx
  ON run_events ((event->>'window'), created_at DESC, seq DESC)
  WHERE type = 'rate_limit.sample';
