-- Up Migration
-- A file that the owner uploaded. The bytes are in the data folder under
-- attachments/<id>. `run_id` is null until a send names the file.
CREATE TABLE attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid REFERENCES runs (id) ON DELETE CASCADE,
  steer_id text,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
  kind text NOT NULL CHECK (kind IN ('image', 'file')),
  media_type text,
  bytes integer NOT NULL CHECK (bytes > 0),
  width integer,
  height integer,
  sha256 text NOT NULL,
  -- The place of the file in the list of the message that sent it. Null
  -- while it is unsent.
  position integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The upload, or the release from a removed or dropped steer. An unsent
  -- file goes 24 hours after it.
  unsent_since timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  CHECK ((kind = 'image') =
    (media_type IS NOT NULL AND width IS NOT NULL AND height IS NOT NULL)),
  CHECK (steer_id IS NULL OR run_id IS NOT NULL)
);
CREATE INDEX attachments_run_idx ON attachments (run_id);
CREATE INDEX attachments_unsent_idx ON attachments (unsent_since)
  WHERE run_id IS NULL AND removed_at IS NULL;
