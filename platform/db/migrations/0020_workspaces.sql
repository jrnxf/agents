-- Up Migration
-- The workspace of a run of an agent with a workspace (M4 6.6, 9). A run has
-- one at most. `volume` is the name of the volume in the container storage.
-- `state` is what is left of the workspace:
--   live     the run has not ended, and the volume and the container are there
--   kept     the run failed or was cancelled, and the volume stays until
--            `keep_until`, for a retry and for a look by the owner
--   removed  the volume is gone
-- `base_commit` is null until the service knows the commit it clones.
CREATE TABLE workspaces (
  run_id uuid PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'live'
    CHECK (state IN ('live', 'kept', 'removed')),
  volume text NOT NULL,
  base_commit text,
  branch text NOT NULL,
  keep_until timestamptz,
  -- The sweeper reads `keep_until` to remove a kept volume, so it needs one.
  CHECK (state <> 'kept' OR keep_until IS NOT NULL)
);
