-- Up Migration
-- One row for each push about a runner thread that the hub claimed (hub copy
-- spec 5.11, issue 12). The hub claims a fact before it sends its push, so a
-- batch that comes again, a second check or a restart of the hub sends no
-- second push. `key` is `entry:<log id>:<seq>` or `command:<id>`. The hub
-- deletes a claim after 48h: a push past its 24h TTL never goes, so an older
-- claim guards nothing. No reference to `thread_copies`: a claim outlives
-- nothing that matters, and the prune removes it.
CREATE TABLE thread_push_claims (
  thread_id uuid NOT NULL,
  key text NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (thread_id, key)
);

-- Down Migration
DROP TABLE thread_push_claims;
