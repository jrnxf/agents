-- Up Migration
-- A reminder acts at a later time with no process that waits (reminders
-- spec 4.1). A push sends a Web Push with its text. A wake starts a fresh
-- run of its agent, with an input and a note from the run that set it.
-- The id is also the job key of its queue job, as `reminder:<id>`. The row
-- and its job are written in one transaction, so they agree after a crash.
CREATE TABLE reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('push', 'wake')),
  fire_at timestamptz NOT NULL,
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 200),
  url text CHECK (char_length(url) <= 2000 AND url ~ '^https?://'),
  agent_id text,
  input json,
  note text CHECK (octet_length(note) <= 4096),
  created_by_run_id uuid REFERENCES runs (id) ON DELETE SET NULL,
  chain_depth integer NOT NULL DEFAULT 0 CHECK (chain_depth >= 0),
  dedupe_key text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'fired', 'cancelled', 'missed', 'failed')),
  failure text,
  fired_run_id uuid REFERENCES runs (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  fired_at timestamptz,
  -- A push has a text and a URL only. A wake names its agent, and has no URL.
  CONSTRAINT reminders_kind_columns CHECK (
    (kind = 'push' AND agent_id IS NULL AND input IS NULL AND note IS NULL)
    OR (kind = 'wake' AND agent_id IS NOT NULL AND url IS NULL)
  ),
  -- A missed or failed reminder says why, in one sentence for the owner.
  CONSTRAINT reminders_failure_check
    CHECK ((failure IS NOT NULL) = (status IN ('missed', 'failed'))),
  CONSTRAINT reminders_fired_check
    CHECK ((fired_at IS NOT NULL) = (status = 'fired')),
  -- A replayed tool call finds its row and sets no second one (spec 4.6).
  CONSTRAINT reminders_dedupe UNIQUE (created_by_run_id, dedupe_key)
);
CREATE INDEX reminders_status_fire_at_idx ON reminders (status, fire_at);
CREATE INDEX reminders_agent_status_idx ON reminders (agent_id, status);

ALTER TABLE runs
  DROP CONSTRAINT runs_trigger_kind_check,
  ADD CONSTRAINT runs_trigger_kind_check
    CHECK (trigger_kind IN
      ('schedule', 'webhook', 'manual', 'retry', 'ticket', 'followup',
       'reminder'));

-- Down Migration
ALTER TABLE runs
  DROP CONSTRAINT runs_trigger_kind_check,
  ADD CONSTRAINT runs_trigger_kind_check
    CHECK (trigger_kind IN
      ('schedule', 'webhook', 'manual', 'retry', 'ticket', 'followup'));
DROP TABLE reminders;
