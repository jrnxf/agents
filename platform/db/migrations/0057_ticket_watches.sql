-- Up Migration
-- The service proposes a ticket list by itself (ticket loop spec 5.1.1).
--
-- ticket_spec_watches: a spec issue with the ready label and open
-- sub-issues, and no list yet. The dispatcher writes its set of open
-- sub-issues at each tick and counts the ticks with no change. After 2 quiet
-- ticks it proposes the list, and the row goes.
--
-- issue_label_waits: a label event of an `issueLabel` trigger whose label is
-- also a ready label of the tickets trigger of the repository (spec 5.2.1).
-- The run starts only after 2 ticks in which the issue stays lone, so a spec
-- that gets its sub-issues soon after its label starts no run.
--
-- ticket_lists.proposed_by: `service` for a list of the dispatcher, so the
-- console can say who proposed it.
CREATE TABLE ticket_spec_watches (
  repository text NOT NULL,
  spec_issue integer NOT NULL,
  -- The open sub-issues of the last tick, in the order of the spec.
  sub_issues integer[] NOT NULL,
  quiet_ticks integer NOT NULL DEFAULT 0,
  -- Why propose refused this set of sub-issues. It tries again only when the
  -- set changes.
  refusal text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repository, spec_issue)
);

CREATE TABLE issue_label_waits (
  agent_id text NOT NULL,
  delivery_id text NOT NULL,
  repository text NOT NULL,
  issue_number integer NOT NULL,
  event text,
  -- The input of the run, from the issue text at the time of the label.
  input json NOT NULL,
  group_key text,
  quiet_ticks integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, delivery_id)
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
DROP TABLE issue_label_waits;
DROP TABLE ticket_spec_watches;
