-- Up Migration
-- The Runs screen lists threads: a first run and its follow-ups (the runs
-- that share `runs.chain`). A thread whose newest run failed needs the owner
-- until the owner opens it. `seen_at` is the last open of the thread page at
-- its newest run.
CREATE TABLE thread_views (
  chain uuid PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE,
  seen_at timestamptz NOT NULL
);

-- Each thread before this migration counts as seen, so an old failure does
-- not fill "Needs you".
INSERT INTO thread_views (chain, seen_at)
SELECT DISTINCT chain, now() FROM runs;

-- The state of each pull request that a thread names, from the last GitHub
-- read. The feed reads it again when it is older than a minute and not
-- merged, so this is a cache: a delete loses nothing.
CREATE TABLE pull_request_states (
  repository text NOT NULL,
  number integer NOT NULL,
  state text NOT NULL CHECK (state IN ('open', 'closed', 'merged')),
  checked_at timestamptz NOT NULL,
  PRIMARY KEY (repository, number)
);

-- The newest run of each thread: the feed sorts and filters threads by it.
CREATE INDEX runs_chain_newest_idx ON runs (chain, created_at DESC, number DESC);

-- Down Migration
DROP INDEX runs_chain_newest_idx;
DROP TABLE pull_request_states;
DROP TABLE thread_views;
