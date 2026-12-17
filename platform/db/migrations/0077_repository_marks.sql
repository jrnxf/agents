-- Up Migration
-- The mark of each repository in the sidebar (needs-you sidebar, issue 06).
-- An upload of the owner, or an icon file that the lookup read from the
-- repository. A lookup that found no file keeps a row with no bytes, so it
-- asks GitHub again only after a day. A lookup that failed keeps its time in
-- failed_at, so the sweep skips the repository for an hour and reads the
-- next ones. The key is the lowercase name, as GitHub names are not
-- case-sensitive.
CREATE TABLE repository_marks (
  repository text PRIMARY KEY,
  source text NOT NULL CHECK (source IN ('upload', 'repo')),
  media_type text,
  bytes bytea,
  path text,
  -- A hash of the bytes: the image URL carries it, so a browser cache keeps
  -- an image until its bytes change.
  version text,
  -- The last read that worked, or the upload. Null when every read of the
  -- repository failed.
  checked_at timestamptz,
  -- The last read that failed, until a read works.
  failed_at timestamptz,
  CHECK ((bytes IS NULL) = (media_type IS NULL)),
  CHECK ((bytes IS NULL) = (version IS NULL)),
  CHECK (source = 'repo' OR (bytes IS NOT NULL AND checked_at IS NOT NULL))
);

-- The names of the repositories that threads name. The list of the marks
-- reads each column with a loose scan: one index probe for each name, not a
-- read of every run.
CREATE INDEX runs_repository_idx ON runs (repository)
  WHERE repository IS NOT NULL;
CREATE INDEX runs_subject_repository_idx ON runs (subject_repository)
  WHERE subject_repository IS NOT NULL;
CREATE INDEX runs_handoff_repository_idx ON runs (handoff_repository)
  WHERE handoff_repository IS NOT NULL;
CREATE INDEX workspaces_repository_idx ON workspaces (repository)
  WHERE repository IS NOT NULL;

-- Down Migration
DROP INDEX workspaces_repository_idx;
DROP INDEX runs_handoff_repository_idx;
DROP INDEX runs_subject_repository_idx;
DROP INDEX runs_repository_idx;
DROP TABLE repository_marks;
