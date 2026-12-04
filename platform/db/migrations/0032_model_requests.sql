-- Up Migration
-- One row for each request of a sandbox to the model proxy of its run (M4
-- 6.11), allowed or refused. The budget of an agent counts `cost_usd` of
-- these rows for a run that has any, and not the cost that the stream of the
-- sandbox reports, because code in the sandbox can forge the stream.
--   refusal   null for a request that went to the model API; else why the
--             proxy refused it: a path that is not allowed, a model that is
--             not on the list, a feature that the proxy does not allow
--             (a server tool, an MCP server, a dearer tier), the spend
--             cap of the run, or too many requests at one time
--   status    the HTTP status that the sandbox got
--   error     the error text of the model API, with the credential removed,
--             or a note on a reply with no final usage, whose cost is an
--             estimate
CREATE TABLE model_requests (
  id bigserial PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  path text NOT NULL,
  model text,
  status integer NOT NULL,
  refusal text CHECK (refusal IN ('endpoint', 'model', 'feature', 'cap', 'busy')),
  input_tokens bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_read_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cost_usd numeric(14, 6) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  duration_ms integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  error text
);

CREATE INDEX model_requests_run_idx ON model_requests (run_id);
