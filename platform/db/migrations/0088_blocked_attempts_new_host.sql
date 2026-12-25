-- Up Migration
-- The needs-you rule asks, for each refused host of a thread, whether an
-- earlier run was refused the same host (newHostWhere in db/threads.ts).
-- Without this index each of those checks scans the created_at index, so the
-- sidebar read grew with the square of the table. The predicate matches the
-- query, so the index holds the network refusals only.
CREATE INDEX blocked_attempts_new_host ON blocked_attempts (subject, created_at)
  WHERE kind = 'network_refused';

-- Down Migration
DROP INDEX blocked_attempts_new_host;
