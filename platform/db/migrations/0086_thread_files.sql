-- Up Migration
-- The files that the entries of each copied thread name (hub copy spec 5.10,
-- issue 10). The hub writes these rows with the entries, in the same
-- transaction, so the daily sweep of `hub_files` finds a named file with no
-- read of the log. A reset or a gone of the log deletes them with the
-- entries. No reference to `hub_files`: the runner sends a file after the
-- batch that names it.
CREATE TABLE thread_files (
  thread_id uuid NOT NULL REFERENCES thread_copies (thread_id) ON DELETE CASCADE,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (thread_id, sha256)
);
CREATE INDEX thread_files_sha256 ON thread_files (sha256);

-- The time of the last put of a file. A put of bytes that the hub holds
-- writes no file, but it moves this time, so the sweep keeps the file 24h
-- more: a device uploads a file, then sends the command that names it.
ALTER TABLE hub_files ADD COLUMN last_put_at timestamptz NOT NULL DEFAULT now();

-- Down Migration
ALTER TABLE hub_files DROP COLUMN last_put_at;
DROP TABLE thread_files;
