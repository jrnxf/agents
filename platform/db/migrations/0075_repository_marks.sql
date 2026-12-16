-- Up Migration
-- The mark of each repository in the sidebar (needs-you sidebar, issue 06).
-- An upload of the owner, or an icon file that the lookup read from the
-- repository. A lookup that found no file keeps a row with no bytes, so it
-- asks GitHub again only after a day. The key is the lowercase name, as
-- GitHub names are not case-sensitive.
CREATE TABLE repository_marks (
  repository text PRIMARY KEY,
  source text NOT NULL CHECK (source IN ('upload', 'repo')),
  media_type text,
  bytes bytea,
  path text,
  -- A hash of the bytes: the image URL carries it, so a browser cache keeps
  -- an image until its bytes change.
  version text,
  checked_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((bytes IS NULL) = (media_type IS NULL)),
  CHECK ((bytes IS NULL) = (version IS NULL)),
  CHECK (source = 'repo' OR bytes IS NOT NULL)
);

-- Down Migration
DROP TABLE repository_marks;
