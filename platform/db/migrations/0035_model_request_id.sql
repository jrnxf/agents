-- Up Migration
-- The model proxy writes each record once (M4 6.11). It makes the id of a
-- request before it sends it, and a write that it tries again after an
-- error finds the row of the first try and adds nothing.
--
-- The cost and the tokens of a sandbox run come from these records alone.
-- The insert of a record adds its cost and its tokens to the run row in the
-- same statement (platform/db/model-requests.ts), so runs.cost_usd of a
-- sandbox run is the sum of its records, and every reader of the run cost
-- reads the records.
ALTER TABLE model_requests ADD COLUMN request_id uuid;
UPDATE model_requests SET request_id = gen_random_uuid();
ALTER TABLE model_requests ALTER COLUMN request_id SET NOT NULL;
ALTER TABLE model_requests
  ADD CONSTRAINT model_requests_request_id_key UNIQUE (request_id);

-- A sandbox run that ended before this migration has the cost of its
-- records, or the higher cost of its stream (0032). The records are the
-- one source now.
UPDATE runs r
SET cost_usd = m.cost_usd,
  input_tokens = m.input_tokens,
  output_tokens = m.output_tokens,
  cache_read_tokens = m.cache_read_tokens,
  cache_creation_tokens = m.cache_write_tokens,
  thinking_tokens = 0
FROM (
  SELECT run_id,
    sum(cost_usd) AS cost_usd,
    sum(input_tokens) AS input_tokens,
    sum(output_tokens) AS output_tokens,
    sum(cache_read_tokens) AS cache_read_tokens,
    sum(cache_write_tokens) AS cache_write_tokens
  FROM model_requests
  GROUP BY run_id
) m
WHERE r.id = m.run_id;
