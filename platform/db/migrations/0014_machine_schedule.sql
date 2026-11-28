-- Up Migration
-- The machine samples and the controls of a schedule (spec 7).

-- One row for each sample of the host, every 5 minutes. The sampler deletes
-- rows older than 24 hours, so the table stays at about 288 rows.
CREATE TABLE machine_samples (
  at timestamptz PRIMARY KEY,
  load1 double precision NOT NULL,
  free_memory_bytes bigint NOT NULL,
  disk_free_bytes bigint,
  db_bytes bigint,
  live_runs integer NOT NULL,
  queued_runs integer NOT NULL
);

-- The state that the owner sets on one schedule. A schedule is the trigger
-- at `schedule_index` of the triggers of the agent. A schedule with no row
-- is not paused.
CREATE TABLE schedule_controls (
  agent_id text NOT NULL,
  schedule_index integer NOT NULL CHECK (schedule_index >= 0),
  paused boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, schedule_index)
);

-- A slot that the owner skipped. The slot makes no run, and the row goes
-- when the slot fires.
CREATE TABLE schedule_skips (
  agent_id text NOT NULL,
  schedule_index integer NOT NULL CHECK (schedule_index >= 0),
  slot_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, schedule_index, slot_key)
);
