-- Up Migration
-- Schedule triggers (spec 5.5, 5.9). The queue (graphile-worker) keeps its
-- own tables in its own schema and migrates itself. These tables hold what
-- the platform needs next to it.

-- One row, id 1. The service writes the time every few seconds and once more
-- at a clean stop. At start, the time in this row is the last moment that
-- the service was known to be alive, so it is the start of the stop range of
-- the missed slots.
CREATE TABLE service_heartbeat (
  id integer PRIMARY KEY CHECK (id = 1),
  beat_at timestamptz NOT NULL
);

-- The queue worker ids of this service. At start the service holds the
-- single-process lock, so a worker id in this table that is not the new one
-- belongs to a dead process. The service unlocks its jobs and deletes the row.
CREATE TABLE queue_workers (
  worker_id text PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT now()
);

-- The unique key of a schedule slot: one run for each agent and local slot.
-- It holds across a backfill and a live fire of one slot, and across the
-- repeat of a local time at the end of daylight saving time. A claim has no
-- run for a short time between the insert and the start of the run.
CREATE TABLE schedule_slots (
  agent_id text NOT NULL,
  slot_key text NOT NULL,
  run_id uuid REFERENCES runs (id) ON DELETE SET NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, slot_key)
);

-- One entry for each agent and each start of the service that found slots
-- past the catch-up window. The range is the stop: from the last heartbeat to
-- the start. The run feed shows the entry with its reason (T40).
CREATE TABLE missed_slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id text NOT NULL,
  from_at timestamptz NOT NULL,
  to_at timestamptz NOT NULL,
  slot_count integer NOT NULL CHECK (slot_count >= 1),
  first_slot text NOT NULL,
  last_slot text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX missed_slots_agent_idx ON missed_slots (agent_id, to_at DESC);
