-- Up Migration
-- The run profile that the service last read at the head of the default
-- branch of each repository (docs/specs/run-profile/spec.md 3.2). The service
-- reads it when a run fetches the head and when the owner opens the profile
-- page. A head profile whose hash is not the approved hash waits for the
-- owner, and the sidebar shows it under Needs you.
--
-- This is a record of a read, not an approval: a new read replaces the row,
-- and the approval lives in profiles and repository_profiles. The key is the
-- lowercase name, as GitHub names are not case-sensitive. `name` keeps the
-- name as the service read it, for the link of the sidebar row.
CREATE TABLE profile_heads (
  repository text PRIMARY KEY CHECK (repository = lower(repository)),
  name text NOT NULL CHECK (lower(name) = repository),
  "commit" text NOT NULL CHECK ("commit" ~ '^[0-9a-f]{40}$'),
  -- none: no profile file. valid: files that pass every check of the
  -- loader. invalid: files that fail one, with no Approve.
  state text NOT NULL CHECK (state IN ('none', 'valid', 'invalid')),
  -- Null for no profile, and for files that cannot be told apart (two
  -- profile files) or read as text.
  hash text CHECK (hash ~ '^[0-9a-f]{64}$'),
  -- When the state or the hash last changed: the age of the wait.
  changed_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz NOT NULL DEFAULT now()
);

-- Down Migration
DROP TABLE profile_heads;
