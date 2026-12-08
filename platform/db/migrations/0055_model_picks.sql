-- Up Migration
-- One pick of a model and an effort for a task, by the router or its fallback
-- (model pick spec 5, 9). The outcome of a pick is the run that points to it.
-- `pool` is the pool of the agent, so the spend of the router counts in the
-- budget of the agent, as the spend of a run does.
CREATE TABLE model_picks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  agent_id text NOT NULL,
  pool text NOT NULL CHECK (pool IN ('plan', 'api')),
  source text NOT NULL CHECK (source IN ('start_form', 'ticket', 'first_stream')),
  router_model text NOT NULL,
  model text NOT NULL,
  effort text NOT NULL
    CHECK (effort IN ('low', 'medium', 'high', 'xhigh', 'max')),
  reason text NOT NULL,
  fallback boolean NOT NULL,
  overridden boolean NOT NULL DEFAULT false,
  usd numeric(14, 6) NOT NULL DEFAULT 0,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  duration_ms integer NOT NULL DEFAULT 0
);

CREATE INDEX model_picks_agent_created_idx ON model_picks (agent_id, created_at);

-- The pick that set the model of a run. Null: the run had no pick.
ALTER TABLE runs
  ADD COLUMN model_pick_id uuid REFERENCES model_picks (id) ON DELETE SET NULL;

-- The pick of a ticket at propose, pinned with the ticket. The owner can
-- change the model and the effort in the approve answer. An item of a list
-- made before this migration has none, and its run takes the first-stream
-- rule.
ALTER TABLE ticket_list_items
  ADD COLUMN model text,
  ADD COLUMN effort text
    CHECK (effort IN ('low', 'medium', 'high', 'xhigh', 'max')),
  ADD COLUMN model_pick_id uuid REFERENCES model_picks (id) ON DELETE SET NULL;

-- Down Migration
ALTER TABLE ticket_list_items
  DROP COLUMN model_pick_id,
  DROP COLUMN effort,
  DROP COLUMN model;
ALTER TABLE runs DROP COLUMN model_pick_id;
DROP TABLE model_picks;
