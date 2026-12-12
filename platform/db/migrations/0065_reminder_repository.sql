-- Up Migration
-- A wake of an agent with a workspace and no fixed repository names the
-- repository of the run it starts (reminders spec 4.1, M4 6.15). The remind
-- tool takes it from run A, and the API from the caller. A wake of any other
-- agent, and every push, has none.
ALTER TABLE reminders
  ADD COLUMN repository text,
  DROP CONSTRAINT reminders_kind_columns,
  ADD CONSTRAINT reminders_kind_columns CHECK (
    (kind = 'push' AND agent_id IS NULL AND input IS NULL AND note IS NULL
      AND repository IS NULL)
    OR (kind = 'wake' AND agent_id IS NOT NULL AND url IS NULL)
  ),
  -- The table holds the same rules as the code, so a later change in code
  -- cannot store a row that breaks them. The pattern is repositoryPattern of
  -- platform/define/triggers.ts. A dedupe key is `call:` and a tool call id,
  -- or `key:` and a key of at most 200 characters.
  ADD CONSTRAINT reminders_repository_check
    CHECK (repository ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'),
  ADD CONSTRAINT reminders_dedupe_key_check
    CHECK (char_length(dedupe_key) BETWEEN 1 AND 256),
  -- Only a fired wake starts a run. The link goes null if the run is deleted.
  ADD CONSTRAINT reminders_fired_run_check
    CHECK (fired_run_id IS NULL OR (kind = 'wake' AND status = 'fired'));

-- Down Migration
ALTER TABLE reminders
  DROP CONSTRAINT reminders_fired_run_check,
  DROP CONSTRAINT reminders_dedupe_key_check,
  DROP CONSTRAINT reminders_repository_check,
  DROP CONSTRAINT reminders_kind_columns,
  DROP COLUMN repository,
  ADD CONSTRAINT reminders_kind_columns CHECK (
    (kind = 'push' AND agent_id IS NULL AND input IS NULL AND note IS NULL)
    OR (kind = 'wake' AND agent_id IS NOT NULL AND url IS NULL)
  );
