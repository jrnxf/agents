-- Up Migration
-- The settings of automations that the owner changed (automations spec 5.10).
-- One row. A null, or no row, is the default of the service.
CREATE TABLE automation_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  -- The limits.
  min_gap_ms integer CHECK (min_gap_ms > 0),
  runs_per_day integer CHECK (runs_per_day > 0),
  active integer CHECK (active > 0),
  -- The defaults of a new automation.
  result text CHECK (result IN ('new_thread', 'continue', 'fresh_session')),
  quiet boolean,
  -- The default permission mode of the owner, by provider id. A provider that
  -- is not here starts in its own default.
  modes json NOT NULL DEFAULT '{}'
);

-- Down Migration
DROP TABLE automation_settings;
