-- Up Migration
-- The key-value store of each agent (spec 3, 6).
--
-- Each agent has its own keys. The tools kv.get and kv.set read and write the
-- rows of the agent of the run and no other rows. A value is any JSON value.
-- The table has no foreign key: agents live in files, not in Postgres.

CREATE TABLE agent_store (
  agent_id text NOT NULL,
  key text NOT NULL,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, key)
);
