-- Up Migration
-- An automation is a saved prompt with a trigger (automations spec 5.1). A
-- `run` starts an agent on a runner. A `reminder` sends a push and adds a
-- line to a thread, and no model runs.
-- The id is also the job key of its queue job, as `automation:<id>`. The row
-- and its job are written in one transaction, so they agree after a crash.
CREATE TABLE automations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('reminder', 'run')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  -- The prompt of a run, or the text of a reminder.
  prompt text NOT NULL CHECK (
    char_length(prompt) BETWEEN 1
      AND CASE kind WHEN 'reminder' THEN 200 ELSE 10000 END
  ),
  trigger json NOT NULL,
  -- `ended`: a "once" automation that fired.
  state text NOT NULL DEFAULT 'active'
    CHECK (state IN ('active', 'paused', 'ended')),
  next_at timestamptz,
  -- The runner that does the work, or that owns the thread of a reminder. No
  -- reference: a paired runner that never opened a line has no row in
  -- hub_runners.
  runner text,
  place json,
  result text CHECK (result IN ('new_thread', 'continue', 'fresh_session')),
  -- No reference: a thread can have no copy yet.
  thread uuid,
  provider text,
  model text,
  effort text,
  permission_mode text,
  quiet boolean,
  daily_cap integer CHECK (daily_cap > 0),
  -- What a run wrote for the next run.
  note text CHECK (octet_length(note) <= 4096),
  note_at timestamptz,
  -- {"kind": "thread", "thread": "<id>"}, or a kind of page, palette or
  -- suggestion.
  made_by json NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- A delete is soft for 30 days, so the owner can undo it.
  deleted_at timestamptz,
  CONSTRAINT automations_note_time
    CHECK ((note IS NULL) = (note_at IS NULL)),
  -- Only an automation that can fire has a due time.
  CONSTRAINT automations_due_when_active CHECK (
    (next_at IS NOT NULL) = (state = 'active' AND deleted_at IS NULL)
  ),
  -- A reminder has a thread and its runner, or neither for a push only.
  CONSTRAINT automations_kind_columns CHECK (
    (kind = 'run'
      AND num_nulls(runner, result, provider, model, permission_mode, quiet,
        daily_cap) = 0)
    OR (kind = 'reminder'
      AND num_nonnulls(place, result, provider, model, effort,
        permission_mode, quiet, daily_cap, note) = 0
      AND (runner IS NULL) = (thread IS NULL))
  )
);
-- One thread makes no twin (spec 5.12). One that a page made has no thread,
-- so it is never a twin.
CREATE UNIQUE INDEX automations_name_of_thread
  ON automations ((made_by->>'thread'), kind, name)
  WHERE deleted_at IS NULL;

-- The history: one row for each due time, or for due times that are skipped
-- or missed one after the other (spec 5.11).
CREATE TABLE automation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  automation_id uuid NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  -- The local time of the due time with its zone, as the slot keys of a
  -- schedule. The unique pair claims the due time, so it fires once. A run
  -- that the owner starts takes no due time, so it has none.
  slot_key text,
  due_at timestamptz NOT NULL,
  -- The last due time of a row that holds more than one.
  due_to timestamptz,
  count integer NOT NULL DEFAULT 1 CHECK (count > 0),
  -- Null until the run has an end or an ask.
  outcome text CHECK (outcome IN
    ('ran', 'quiet', 'failed', 'skipped', 'missed', 'waits')),
  reason text,
  detail text CHECK (char_length(detail) <= 200),
  started_at timestamptz,
  ended_at timestamptz,
  late_ms bigint CHECK (late_ms >= 0),
  waited_ms bigint CHECK (waited_ms >= 0),
  thread uuid,
  -- The id of the command that started the run.
  command uuid,
  by text NOT NULL DEFAULT 'trigger' CHECK (by IN ('trigger', 'owner')),
  CONSTRAINT automation_runs_slot UNIQUE (automation_id, slot_key),
  CONSTRAINT automation_runs_slot_of_trigger
    CHECK ((slot_key IS NULL) = (by = 'owner')),
  CONSTRAINT automation_runs_folded CHECK (
    (due_to IS NOT NULL) = (count > 1)
    AND (count = 1 OR coalesce(outcome IN ('skipped', 'missed'), false))
  ),
  CONSTRAINT automation_runs_reason_given CHECK (
    (reason IS NOT NULL)
      = coalesce(outcome IN ('failed', 'skipped', 'missed'), false)
  )
);
CREATE INDEX automation_runs_due_idx
  ON automation_runs (automation_id, due_at DESC);

-- Down Migration
DROP TABLE automation_runs;
DROP TABLE automations;
