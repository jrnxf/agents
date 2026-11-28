-- Up Migration
-- Approvals of `ask` tool calls (spec 5.7).
--
-- One row is one answer of the owner. Calls of one wait with the same tool
-- name and the same input (without `reason`) cannot be told apart on the
-- resume, so they share one row: `calls` counts them, and `uses` counts the
-- repeat calls that took the answer. A row never gives out more uses than
-- it has calls, so one approved call can run one time at most.
--
-- States:
-- - pending: the owner has not answered.
-- - approved, denied: the owner answered.
-- - not_used: approved, but the model did not make the call again before
--   the run ended.
-- - cancelled: the run ended before the owner answered.

CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  -- The wait of the run that opened the approval: 1 for the first wait.
  wait integer NOT NULL CHECK (wait >= 1),
  -- The order of the calls in the wait, from 1. Rows of one wait have the
  -- same created_at, so this gives the order of the cards.
  position integer NOT NULL CHECK (position >= 1),
  -- The step of the call in the transcript. Null when no step was stored.
  step integer,
  tool_name text NOT NULL,
  -- The tool_use id of the last call of the row.
  tool_use_id text NOT NULL,
  -- The input without `reason`, and its canonical text for the match.
  input json NOT NULL,
  match_key text NOT NULL,
  reason text,
  question text NOT NULL,
  effect text NOT NULL,
  fields json NOT NULL,
  body text,
  calls integer NOT NULL DEFAULT 1 CHECK (calls >= 1),
  uses integer NOT NULL DEFAULT 0 CHECK (uses >= 0 AND uses <= calls),
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'approved', 'denied', 'not_used', 'cancelled')),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  CHECK ((state IN ('approved', 'denied', 'not_used')) = (answered_at IS NOT NULL)),
  UNIQUE (run_id, wait, tool_name, match_key),
  UNIQUE (run_id, wait, position)
);

CREATE INDEX approvals_run_state ON approvals (run_id, state);
