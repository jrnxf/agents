-- Up Migration
-- A follow-up run goes on with the session and the workspace of an ended run.
-- `continues` names that run. `chain` names the first run of the chat.
ALTER TABLE runs
  ADD COLUMN continues uuid REFERENCES runs (id) ON DELETE SET NULL,
  ADD COLUMN chain uuid REFERENCES runs (id);
UPDATE runs SET chain = id;
ALTER TABLE runs
  ALTER COLUMN chain SET NOT NULL,
  DROP CONSTRAINT runs_trigger_kind_check,
  ADD CONSTRAINT runs_trigger_kind_check
    CHECK (trigger_kind IN
      ('schedule', 'webhook', 'manual', 'retry', 'ticket', 'followup'));
CREATE INDEX runs_chain_idx ON runs (chain, created_at);
CREATE INDEX runs_continues_idx ON runs (continues);
-- Why a workspace went before its run's keep time, or at it.
-- `held_by`: the run that copies this workspace now. No path removes a held
-- volume or its mirror refs (interactive session spec 5.2).
-- `repository`: the repository of the chat, set at the open of its first
-- run and copied by each later run. Null on a row from before this migration.
ALTER TABLE workspaces
  ADD COLUMN removed_reason text
    CHECK (removed_reason IN ('keep_time', 'disk', 'follow_up')),
  ADD COLUMN held_by uuid REFERENCES runs (id) ON DELETE SET NULL,
  ADD COLUMN repository text;
