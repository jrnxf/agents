-- Up Migration
-- The approved run profiles (docs/specs/run-profile/spec.md 3.2). A profile
-- is the two files .agents/profile.jsonc (or profile.json) and
-- .agents/Containerfile at the head of the default branch. The owner approves
-- their exact content, and the approval pins the hash of the two files.
--
-- One row for each approved content of a repository. A row is never changed,
-- and never removed while a workspace names its hash. It keeps the text of
-- both files, so a run never reads the profile from git again, and the
-- service can build a swept image again. The same content in two
-- repositories is two approvals, so the repository is part of the key. The
-- key is the lowercase name, as GitHub names are not case-sensitive.
CREATE TABLE profiles (
  repository text NOT NULL CHECK (repository = lower(repository)),
  hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  file_name text NOT NULL CHECK (file_name IN ('profile.jsonc', 'profile.json')),
  profile text NOT NULL,
  -- Null when the repository has no image file: the run uses the base image.
  containerfile text,
  approved_by text NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repository, hash)
);

-- The current approved profile of each repository. A repository with no row
-- has no approved profile, and its runs get the platform defaults.
CREATE TABLE repository_profiles (
  repository text PRIMARY KEY CHECK (repository = lower(repository)),
  hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (repository, hash) REFERENCES profiles (repository, hash)
);

-- Down Migration
DROP TABLE repository_profiles;
DROP TABLE profiles;
