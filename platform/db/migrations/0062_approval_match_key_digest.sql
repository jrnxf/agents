-- Up Migration
-- The unique rule of an approval (migration 0007) held the whole match key,
-- which is the canonical text of the input of the call. Postgres refuses a
-- btree index row over about 2,700 bytes, so a call with a long input, such
-- as `pr.open` with a long body, failed its run. The rule now holds the
-- MD5 digest of the match key: one wait still has one card for each tool
-- and input, and the input can have any size. `md5` is the digest that
-- Postgres can index with no extension. Two inputs with one digest could
-- only fail the insert of the second card in the run that made them.
ALTER TABLE approvals
  DROP CONSTRAINT approvals_run_id_wait_tool_name_match_key_key;

CREATE UNIQUE INDEX approvals_run_wait_tool_match_key
  ON approvals (run_id, wait, tool_name, md5(match_key));

-- Down Migration
DROP INDEX approvals_run_wait_tool_match_key;

ALTER TABLE approvals
  ADD CONSTRAINT approvals_run_id_wait_tool_name_match_key_key
  UNIQUE (run_id, wait, tool_name, match_key);
