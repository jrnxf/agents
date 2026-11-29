-- Up Migration
-- The session store of the Agent SDK (spec 5.5). The design follows the
-- Postgres reference adapter of the SDK repository: one row for each
-- transcript entry, and the identity column gives the order within a key.
-- See platform/runtime/session-store.ts for the source link.
--
-- Changes from the reference:
-- - `entry` is json, not jsonb. jsonb rejects a NUL escape and a lone
--   surrogate in a string, which tool output can hold. The SDK then drops the
--   batch, and a resume misses the turn.
-- - `uuid` copies the uuid of the entry. The unique index makes it an
--   idempotency key, as the SessionStore contract asks: a retried append does
--   not write an entry two times. Entries without a uuid are all kept.
CREATE TABLE session_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_key text NOT NULL,
  session_id text NOT NULL,
  -- NULL is the main transcript. The SDK never sends an empty subpath.
  subpath text CHECK (subpath <> ''),
  uuid text,
  entry json NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX session_entries_key_idx
  ON session_entries (project_key, session_id, subpath, id);

CREATE UNIQUE INDEX session_entries_uuid_idx
  ON session_entries (project_key, session_id, subpath, uuid)
  NULLS NOT DISTINCT
  WHERE uuid IS NOT NULL;
