-- Up Migration
-- The ledger of tool calls (spec 5.6).
--
-- One row is one tool call of a run, keyed on the tool_use_id that the CLI
-- sends in `_meta` (risk U1). The wrapper writes the row before the handler
-- runs and the result after it, so a row in `started` after a crash is a
-- call whose result is not known.
--
-- States:
-- - started: the handler runs, or ran and the process died first.
-- - done: the result is known, from the handler or from the reconcile.
-- - failed: the handler threw.
-- - interrupted: a read call with no result. It can run again.
-- - not_applied: the reconcile found that the write did not take effect.
-- - asked: a write with no reconcile. The owner decides if it runs again.
-- - abandoned: the owner chose not to run it again.

CREATE TABLE tool_calls (
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  tool_use_id text NOT NULL,
  tool_name text NOT NULL,
  effect text NOT NULL CHECK (effect IN ('read', 'write')),
  -- The input of the model without `reason`, for the reconcile.
  input json NOT NULL,
  -- 1 for the first run of the handler. A read that runs again and a write
  -- that the owner approved again count up.
  attempt integer NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  state text NOT NULL DEFAULT 'started'
    CHECK (state IN ('started', 'done', 'failed', 'interrupted',
                     'not_applied', 'asked', 'abandoned')),
  -- What gave the result: the handler or the reconcile.
  source text CHECK (source IN ('handler', 'reconcile')),
  -- The text that the model gets for the call.
  output text,
  is_error boolean NOT NULL DEFAULT false,
  -- The first line of the error of a failed handler.
  error text,
  -- The note of the owner for an abandoned call.
  note text,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  PRIMARY KEY (run_id, tool_use_id),
  CHECK ((state IN ('done', 'failed')) = (output IS NOT NULL)),
  CHECK ((state IN ('done', 'failed')) = (source IS NOT NULL)),
  CHECK ((state = 'started') = (ended_at IS NULL))
);

-- Recovery (T31) asks for the calls of a run with a start and no result.
CREATE INDEX tool_calls_started ON tool_calls (run_id)
  WHERE state = 'started';

-- An approval asks for a call (spec 5.7), or asks if an interrupted write
-- runs again (spec 5.6). A rerun never answers a repeat call of the model.
ALTER TABLE approvals ADD COLUMN kind text NOT NULL DEFAULT 'call'
  CHECK (kind IN ('call', 'rerun'));
