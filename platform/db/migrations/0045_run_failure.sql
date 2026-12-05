-- Up Migration
-- The typed cause of a failed run (docs/specs/run-failure.md). The layer is
-- where the failure was made, the facts hold the status, the error type and
-- the limit records, and failure_request points at the failed model request.
-- It has no foreign key: a request record can still wait in memory when the
-- run ends.
ALTER TABLE runs
  ADD COLUMN failure_layer text CHECK (
    failure_layer IN (
      'model_api', 'model_proxy', 'sandbox', 'tool', 'github', 'budget',
      'schema', 'platform'
    )
  ),
  ADD COLUMN failure_request uuid,
  ADD COLUMN failure_facts jsonb;

-- The pool of the credential that the proxy used, the error.type of the JSON
-- error body, and the request-id reply header of the model API.
ALTER TABLE model_requests
  ADD COLUMN pool text CHECK (pool IN ('plan', 'api')),
  ADD COLUMN error_type text,
  ADD COLUMN upstream_request_id text;

-- "Start past the limit": the owner let one queued run pass one budget check.
CREATE TABLE budget_overrides (
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (
    reason IN ('agent', 'ceiling', 'agent-share', 'api-cap')
  ),
  by text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, reason)
);
