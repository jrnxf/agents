-- Up Migration
-- A finding: one fact about one repository, or about none, that can come
-- back (findings spec 5.1 and 5.2). It belongs to the platform, not to one
-- agent. The table holds the same rules as platform/findings/check.ts, so a
-- later change in code cannot store a row that breaks them.
CREATE TABLE findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL
    CHECK (kind ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(kind) <= 40),
  -- The pattern is repositoryPattern of platform/define/triggers.ts.
  repository text CHECK (repository ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'),
  -- Trimmed, with each run of white space folded to one space.
  signature text NOT NULL CHECK (
    length(signature) BETWEEN 1 AND 200
    AND signature = btrim(signature)
    AND signature NOT LIKE '%  %'
    AND signature !~ '[\n\r\t]'
  ),
  title text NOT NULL CHECK (
    length(title) BETWEEN 1 AND 120 AND title !~ '[\n\r]'
  ),
  state text NOT NULL DEFAULT 'open'
    CHECK (state IN ('open', 'known', 'fixed')),
  count integer NOT NULL DEFAULT 1 CHECK (count >= 1),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  -- Why the state changed, such as "Ticket #301".
  state_note text CHECK (length(state_note) <= 200),
  -- The ticket or the pull request that works on the finding.
  link text CHECK (link ~ '^https://' AND length(link) <= 2000),
  -- How many times a fixed finding came back.
  reopened_count integer NOT NULL DEFAULT 0 CHECK (reopened_count >= 0)
);

-- One row for each key. A finding with no repository has a key too.
CREATE UNIQUE INDEX findings_key
  ON findings (kind, repository, signature) NULLS NOT DISTINCT;

-- The list: open first, the newest sighting first.
CREATE INDEX findings_state_last_seen ON findings (state, last_seen_at);

-- One row for each run that saw a finding. The primary key makes one run
-- count once, so a replay of the report counts nothing.
CREATE TABLE finding_sightings (
  finding_id uuid NOT NULL REFERENCES findings (id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  agent_id text NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  -- What this report did to the finding.
  outcome text NOT NULL CHECK (outcome IN ('new', 'repeat', 'reopened')),
  pull_request integer CHECK (pull_request > 0),
  commit text CHECK (commit ~ '^[0-9a-f]{40}$'),
  url text CHECK (url ~ '^https://' AND length(url) <= 2000),
  -- A short note for the next reader. Not tool output.
  detail text CHECK (length(detail) <= 500),
  PRIMARY KEY (finding_id, run_id)
);

-- The push rule reads the sightings of one run.
CREATE INDEX finding_sightings_run ON finding_sightings (run_id);

-- Down Migration
DROP TABLE finding_sightings;
DROP TABLE findings;
