-- Up Migration
-- A pause of a pool whose credential the model API refused (credential health
-- spec 4.2). An open row (resumed_at null) means the pool is paused, and a
-- closed row is history. The row never holds the credential, and no hash of
-- it.
CREATE TABLE credential_pauses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pool text NOT NULL CHECK (pool IN ('plan', 'api')),
  paused_at timestamptz NOT NULL DEFAULT now(),
  -- The run whose 401 paused the pool.
  run_id uuid REFERENCES runs (id) ON DELETE SET NULL,
  status integer NOT NULL,
  error_type text,
  upstream_request_id text,
  -- The last resume check: when, and its HTTP status or "error".
  checked_at timestamptz,
  check_result text,
  resumed_at timestamptz,
  resumed_by text CHECK (resumed_by IN ('check', 'owner')),
  CONSTRAINT credential_pauses_resume_check
    CHECK ((resumed_at IS NULL) = (resumed_by IS NULL))
);

-- One open pause per pool. Two 401s at one time open one pause.
CREATE UNIQUE INDEX credential_pauses_open
  ON credential_pauses (pool) WHERE resumed_at IS NULL;

-- Down Migration
DROP TABLE credential_pauses;
