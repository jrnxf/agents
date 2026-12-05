-- Up Migration
-- What the agent found, apart from the state of the run (spec 5.3): "ok",
-- "warn" (a known problem goes on) or "alert" (a new problem). The feed
-- shows it as the icon of a passed run. Null when the agent gave none, and
-- for the runs from before this column: the icon then shows the state.
ALTER TABLE runs
  ADD COLUMN result_level text CHECK (result_level IN ('ok', 'warn', 'alert'));
