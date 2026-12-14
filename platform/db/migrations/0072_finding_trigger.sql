-- Up Migration
-- The finding trigger (findings spec 5.6). A run that a finding starts has
-- the trigger kind `finding`, and its row in finding_trigger_runs. The row
-- and the run commit in one transaction, so a crash starts no second run.
ALTER TABLE runs
  DROP CONSTRAINT runs_trigger_kind_check,
  ADD CONSTRAINT runs_trigger_kind_check
    CHECK (trigger_kind IN
      ('schedule', 'webhook', 'manual', 'retry', 'ticket', 'followup',
       'reminder', 'finding'));

-- One row for each run that a finding started. An agent starts once for a
-- finding until it becomes open again: the task compares created_at with
-- findings.state_changed_at.
CREATE TABLE finding_trigger_runs (
  run_id uuid PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE,
  finding_id uuid NOT NULL REFERENCES findings (id) ON DELETE CASCADE,
  agent_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX finding_trigger_runs_finding_agent
  ON finding_trigger_runs (finding_id, agent_id, created_at);

-- Down Migration
DROP TABLE finding_trigger_runs;
ALTER TABLE runs
  DROP CONSTRAINT runs_trigger_kind_check,
  ADD CONSTRAINT runs_trigger_kind_check
    CHECK (trigger_kind IN
      ('schedule', 'webhook', 'manual', 'retry', 'ticket', 'followup',
       'reminder'));
