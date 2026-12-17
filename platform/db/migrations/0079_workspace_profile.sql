-- Up Migration
-- The run profile that a run uses (docs/specs/run-profile/spec.md 3.2, 3.3).
-- A new run, a retry and a follow-up take the current approved profile of
-- their repository at their first start, and a resume keeps it. Null: the
-- run got the platform defaults, as its repository had no approved profile,
-- or the row is from before this migration.
--
-- The foreign key keeps each approval that a workspace names, so a delete of
-- a profile in use fails. profiles keys the lowercase name, and the row keeps
-- the name as the start gave it, so the key reads a lowercase copy. A row
-- marked removed clears its hash (platform/db/workspaces.ts), as its run
-- never starts again, so the profile can then go.
--
-- The check: a key with a null part is not checked, so a hash with no
-- repository would name no profile.
ALTER TABLE workspaces
  ADD COLUMN profile_hash text,
  ADD COLUMN profile_repository text GENERATED ALWAYS AS (lower(repository)) STORED,
  ADD CONSTRAINT workspaces_profile_fkey
    FOREIGN KEY (profile_repository, profile_hash)
    REFERENCES profiles (repository, hash),
  ADD CONSTRAINT workspaces_profile_repository_check
    CHECK (profile_hash IS NULL OR repository IS NOT NULL);

-- Down Migration
ALTER TABLE workspaces
  DROP CONSTRAINT workspaces_profile_repository_check,
  DROP CONSTRAINT workspaces_profile_fkey,
  DROP COLUMN profile_repository,
  DROP COLUMN profile_hash;
