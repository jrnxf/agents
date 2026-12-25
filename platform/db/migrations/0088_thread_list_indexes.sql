-- Up Migration
-- Indexes for the thread and run lists of a large account. Each one keeps
-- a read from a scan or a sort of a whole table.

-- The first refusal of a host (`newHostWhere`): the needs-you reads look
-- for an earlier refusal of the same host for each refusal. With no index
-- each look scans every older refusal, so the sidebar grew with the square
-- of the refusals.
CREATE INDEX blocked_attempts_refused_host
  ON blocked_attempts (subject, created_at, run_id)
  WHERE kind = 'network_refused';

-- The newest run of each thread (`newestOf`). INCLUDE lets the DISTINCT ON
-- read each column from the index alone, in its order, with no sort. It
-- replaces the index of the same key without the columns.
CREATE INDEX runs_chain_newest_cover
  ON runs (chain, created_at DESC, number DESC)
  INCLUDE (id, state, ended_at);
DROP INDEX runs_chain_newest_idx;

-- The open handoff offers of the threads (`hasOpenOfferOf`). Few runs offer
-- a handoff, so the set of threads with an offer reads this small index
-- instead of every run.
CREATE INDEX runs_handoff_offer_idx ON runs (chain)
  WHERE handoff_task IS NOT NULL;

-- The list of all runs (`listAllRuns`) sorts by the creation time cut to
-- the millisecond. The three-argument date_trunc is immutable, so it can
-- be indexed, and it gives the same value as the two-argument one.
CREATE INDEX runs_created_ms_idx
  ON runs ((date_trunc('milliseconds', created_at, 'UTC')), id);

-- A page of the copied threads (`readCopyPage`): the copies that are not
-- gone, archived or not, newest `lastAt` first.
CREATE INDEX thread_copies_list
  ON thread_copies (
    (coalesce((summary->>'archived')::boolean, false)),
    ((summary->>'lastAt')::double precision) DESC NULLS LAST,
    thread_id
  )
  WHERE gone_at IS NULL;

-- Down Migration
DROP INDEX thread_copies_list;
DROP INDEX runs_created_ms_idx;
DROP INDEX runs_handoff_offer_idx;
CREATE INDEX runs_chain_newest_idx ON runs (chain, created_at DESC, number DESC);
DROP INDEX runs_chain_newest_cover;
DROP INDEX blocked_attempts_refused_host;
