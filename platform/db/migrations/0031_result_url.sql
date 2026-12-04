-- Up Migration
-- The link of the result of a run, such as its pull request (M4 7, 8 E4).
-- The run writes it with the result sentence, so a list of runs reads it with
-- the run and does not scan the events of each run.
ALTER TABLE runs ADD COLUMN result_url text;

-- The runs that ended before this column: the url of the last result event
-- of each run that passed, as the model wrote it. The API checks each value
-- before it sends it, as it did when it read the events.
UPDATE runs
SET result_url = last.url
FROM (
  SELECT DISTINCT ON (run_id) run_id, event #>> '{structuredOutput,url}' AS url
  FROM run_events
  WHERE type = 'result'
  ORDER BY run_id, seq DESC
) AS last
WHERE runs.id = last.run_id
  AND runs.state = 'succeeded'
  AND last.url IS NOT NULL;
