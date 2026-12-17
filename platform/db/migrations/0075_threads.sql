-- Up Migration
-- What the owner set on a thread (needs-you sidebar, spec 4.2). One column
-- now: the end of a snooze. A row exists only after the first write, so a
-- thread with no row has no snooze. A new run of the thread clears the
-- snooze (decision 5). "Settled" is derived and has no column (decision 1).
CREATE TABLE threads (
  chain uuid PRIMARY KEY REFERENCES runs (id) ON DELETE CASCADE,
  snoozed_until timestamptz
);

-- Down Migration
DROP TABLE threads;
