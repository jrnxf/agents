-- Up Migration
-- The repository and the network level of a run (M4 6.15).
--
-- An agent with no fixed repository gets one for each run: from the start
-- form, the issue of a label, a ticket or a handoff. The run row keeps it
-- until its first open makes the workspace row, which then holds it.
ALTER TABLE runs ADD COLUMN repository text
  CHECK (repository IS NULL OR repository ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$');

-- The network level of each repository whose level is not `limited`. A
-- repository with no row is `limited`. Only the owner sets a level, in the
-- web app. GitHub names are not case-sensitive, so the key is lower case.
CREATE TABLE repository_networks (
  repository text PRIMARY KEY CHECK (repository = lower(repository)),
  level text NOT NULL CHECK (level IN ('none', 'full')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The level of the last start of the sandbox of a run. Null on a row from
-- before this migration.
ALTER TABLE workspaces ADD COLUMN network text
  CHECK (network IS NULL OR network IN ('none', 'limited', 'full'));

-- Down Migration
ALTER TABLE workspaces DROP COLUMN network;
DROP TABLE repository_networks;
ALTER TABLE runs DROP COLUMN repository;
