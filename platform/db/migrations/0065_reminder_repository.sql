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
  );

-- Down Migration
ALTER TABLE reminders
  DROP CONSTRAINT reminders_kind_columns,
  DROP COLUMN repository,
  ADD CONSTRAINT reminders_kind_columns CHECK (
    (kind = 'push' AND agent_id IS NULL AND input IS NULL AND note IS NULL)
    OR (kind = 'wake' AND agent_id IS NOT NULL AND url IS NULL)
  );
