-- Up Migration
-- The title of a thread (needs-you sidebar, issue 05). A null title reads the
-- template title of the first run. `title_source` says who wrote it: the
-- template, a model call from the task, one from the task and the result,
-- or the owner. An owner title is locked: the calls skip it. `title_at` is
-- the start of the call (or the rename) that wrote it, so a slow call never
-- writes over a newer title.
ALTER TABLE threads
  ADD COLUMN title text,
  ADD COLUMN title_source text NOT NULL DEFAULT 'template'
    CHECK (title_source IN ('template', 'task', 'result', 'owner')),
  ADD COLUMN title_at timestamptz;

-- One row for each title call, so its spend counts in the budget of the
-- agent, as model_picks does for the router. No foreign key: the spend
-- stays when a run goes.
CREATE TABLE title_calls (
  id bigserial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  chain uuid NOT NULL,
  agent_id text NOT NULL,
  pool text NOT NULL,
  model text NOT NULL,
  ok boolean NOT NULL,
  usd numeric(14, 6) NOT NULL DEFAULT 0,
  duration_ms integer NOT NULL DEFAULT 0
);
CREATE INDEX title_calls_pool_created_at ON title_calls (pool, created_at);

-- Down Migration
DROP TABLE title_calls;
ALTER TABLE threads
  DROP COLUMN title,
  DROP COLUMN title_source,
  DROP COLUMN title_at;
