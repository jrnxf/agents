-- Up Migration
-- Runs, their steps and their event log (spec 5.3, 5.4).
--
-- JSON columns are `json`, not `jsonb`, as in 0002_sessions.sql: jsonb rejects
-- a NUL escape (\u0000) and a lone surrogate in a string. Tool output can
-- hold both, and a rejected insert would lose the event. `json` keeps the
-- text as it is, and nothing here filters on the inside of a document.
--
-- Left out on purpose, and added by the task that needs it:
-- - Approvals get their own table (T24 to T27). A run only has the state
--   `waiting`.
-- - The trigger detail (the slot, the delivery id) is free-form json, so the
--   trigger tasks (T20 to T23) need no change here.

-- The last run number of each agent. One row lock on this table serialises
-- two creates for one agent. The update runs in the transaction of the
-- insert, so a failed insert gives its number back and leaves no gap.
CREATE TABLE agent_run_counters (
  agent_id text PRIMARY KEY,
  last_number integer NOT NULL
);

CREATE TABLE runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id text NOT NULL,
  number integer NOT NULL CHECK (number >= 1),
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled')),
  trigger_kind text NOT NULL
    CHECK (trigger_kind IN ('schedule', 'webhook', 'manual', 'retry')),
  trigger_detail json,
  -- A retry names the failed run. The failed run does not change (spec 5.8).
  retry_of uuid REFERENCES runs (id) ON DELETE SET NULL,
  input json,
  title text NOT NULL,
  -- Copied from the agent at the start. The cost sums by pool need it, and a
  -- later change of the agent file must not move old runs to another pool.
  pool text NOT NULL CHECK (pool IN ('plan', 'api')),

  result_sentence text,
  fold_label text,

  failed_step integer CHECK (failed_step >= 1),
  failure_message text,

  -- For resume (T26, T30): the SDK session and the saved state of the mapper.
  session_id text,
  mapper_state json,

  -- The total of the run, as the SDK reports it. An estimate (risk R8).
  cost_usd numeric(14, 6) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  cache_read_tokens bigint NOT NULL DEFAULT 0,
  cache_creation_tokens bigint NOT NULL DEFAULT 0,
  thinking_tokens bigint NOT NULL DEFAULT 0,

  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  ended_at timestamptz,

  CONSTRAINT runs_failure_only_when_failed CHECK (
    (state = 'failed' AND failure_message IS NOT NULL)
    OR (state <> 'failed' AND failed_step IS NULL AND failure_message IS NULL)
  )
);

-- The run feed: newest first by number, with the number as the cursor. It
-- also makes the number unique for its agent.
CREATE UNIQUE INDEX runs_agent_number_idx ON runs (agent_id, number DESC);

-- The budget sums (T32 to T34): the cost of an agent over 7 days, and the cost
-- of a pool over 7 days or a month. The range is on created_at, and INCLUDE
-- lets the sum read the cost from the index alone.
CREATE INDEX runs_agent_created_idx ON runs (agent_id, created_at) INCLUDE (cost_usd);
CREATE INDEX runs_pool_created_idx ON runs (pool, created_at) INCLUDE (cost_usd);

-- The start of the service and the queue look at live runs only.
CREATE INDEX runs_live_idx ON runs (state, created_at)
  WHERE state IN ('queued', 'running', 'waiting');

CREATE INDEX runs_retry_of_idx ON runs (retry_of) WHERE retry_of IS NOT NULL;

-- One row for each step (spec 5.3). Tokens and cost are NULL until the
-- model call of the step ends. The cost is an estimate.
CREATE TABLE run_steps (
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  step integer NOT NULL CHECK (step >= 1),
  kind text NOT NULL CHECK (kind IN ('text', 'thinking', 'tool')),
  status text NOT NULL
    CHECK (status IN ('running', 'done', 'error', 'dropped', 'stopped')),
  tool_name text,
  tool_use_id text,
  duration_ms integer CHECK (duration_ms >= 0),
  input_tokens bigint,
  output_tokens bigint,
  cache_read_tokens bigint,
  cache_creation_tokens bigint,
  thinking_tokens bigint,
  cost_usd numeric(14, 6) CHECK (cost_usd >= 0),
  PRIMARY KEY (run_id, step)
);

-- One row for each stored platform event (spec 5.4). The primary key is the
-- idempotency key of a replay, and the order of the replay for SSE.
CREATE TABLE run_events (
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq >= 1),
  type text NOT NULL,
  event json NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, seq)
);
