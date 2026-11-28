-- Up Migration
-- Webhook deliveries (spec 5.9). The route stores the delivery id of each
-- signed request and ignores a repeat. The key is the agent and the id, so two
-- agents may see the same id. A claim has no run for a short time between the
-- insert and the start of the run.
CREATE TABLE webhook_deliveries (
  agent_id text NOT NULL,
  delivery_id text NOT NULL,
  run_id uuid REFERENCES runs (id) ON DELETE SET NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, delivery_id)
);
