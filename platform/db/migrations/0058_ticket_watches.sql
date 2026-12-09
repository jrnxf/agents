-- Up Migration
-- The service proposes a ticket list by itself (ticket loop spec 5.1.1).
--
-- ticket_spec_watches: a spec issue with the ready label and open
-- sub-issues, and no list yet. A sub_issues webhook proposes its list 15s
-- after the last change. The dispatcher tick is the fallback for a delivery
-- that never came: it writes the set of open sub-issues at each tick and
-- counts the ticks with no change. After 2 quiet ticks it proposes the list,
-- and the row goes.
--
-- ticket_lists.proposed_by: `service` for a list that the service proposed
-- by itself, so the console can say who proposed it.
CREATE TABLE ticket_spec_watches (
  repository text NOT NULL,
  spec_issue integer NOT NULL,
  -- The open sub-issues of the last read, in the order of the spec.
  sub_issues integer[] NOT NULL,
  quiet_ticks integer NOT NULL DEFAULT 0,
  -- Why propose last refused this spec. Each tick tries again, and only a
  -- new reason sends a push.
  refusal text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repository, spec_issue)
);

ALTER TABLE ticket_lists
  ADD COLUMN proposed_by text NOT NULL DEFAULT 'owner',
  ADD CONSTRAINT ticket_lists_proposed_by CHECK (
    proposed_by IN ('owner', 'service')
  );

-- Down Migration
ALTER TABLE ticket_lists
  DROP CONSTRAINT ticket_lists_proposed_by,
  DROP COLUMN proposed_by;
DROP TABLE ticket_spec_watches;
