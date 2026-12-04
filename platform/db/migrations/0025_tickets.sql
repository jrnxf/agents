-- Up Migration
-- The ticket loop (ticket loop spec 5.1 to 5.4, 7): the approved lists, their
-- pinned tickets, the claims, and the blocker cards of the owner.
--
-- The approval of a list is the list row itself: its state, version, note and
-- answer time. Spec 5.1 makes the list the only approval record, and the
-- routes of spec 8 answer the list by its own version. So `ticket_cards`
-- holds only the blocker cards of spec 5.4, and no second copy of a list
-- answer.

-- A ticket run has the trigger kind `ticket`. Its detail names the repository
-- and the issue number.
ALTER TABLE runs
  DROP CONSTRAINT runs_trigger_kind_check,
  ADD CONSTRAINT runs_trigger_kind_check
    CHECK (trigger_kind IN ('schedule', 'webhook', 'manual', 'retry', 'ticket'));

-- One list of tickets of one repository (spec 5.1). `version` goes up by 1
-- with each change of the list. An answer names the version that the owner
-- saw, and an answer with an older version gets 409.
CREATE TABLE ticket_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- `owner/repo`.
  repository text NOT NULL CHECK (repository ~ '^[^/\s]+/[^/\s]+$'),
  spec_issue integer NOT NULL CHECK (spec_issue >= 1),
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'approved', 'denied', 'closed')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  answer_note text,
  answered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  -- A pending list has no answer. A list that was approved or denied has one.
  -- A pending list that a newer list replaced closes with no answer.
  CONSTRAINT ticket_lists_answer_when_answered CHECK (
    (state = 'pending' AND answered_at IS NULL AND answer_note IS NULL)
    OR (state IN ('approved', 'denied') AND answered_at IS NOT NULL)
    OR state = 'closed'
  ),
  CONSTRAINT ticket_lists_closed_at_when_closed CHECK (
    (state = 'closed') = (closed_at IS NOT NULL)
  )
);

-- A repository has one approved list at a time (spec 5.1). The approval of a
-- new list closes the old one in the same transaction.
CREATE UNIQUE INDEX ticket_lists_one_approved_idx ON ticket_lists (repository)
  WHERE state = 'approved';

CREATE INDEX ticket_lists_state_idx ON ticket_lists (state, created_at);

-- One pinned ticket of a list (spec 5.1). A ticket runs only while its live
-- revision and blockers equal these. The run reads the pinned title and body,
-- not the live text.
CREATE TABLE ticket_list_items (
  list_id uuid NOT NULL REFERENCES ticket_lists (id) ON DELETE CASCADE,
  issue_number integer NOT NULL CHECK (issue_number >= 1),
  -- The order of the list, from 1. The dispatcher claims the first ready one.
  position integer NOT NULL CHECK (position >= 1),
  node_id text NOT NULL,
  -- The SHA-256 of the title and the body, in hex.
  revision text NOT NULL CHECK (revision ~ '^[0-9a-f]{64}$'),
  title text NOT NULL,
  body text NOT NULL,
  -- The pinned `blockedBy` list: [{ nodeId, repository, number }]. A blocker
  -- can be in another repository, so the node id is the key.
  blocked_by json NOT NULL,
  -- Set when the owner cancels the ticket on a blocker card (spec 5.4).
  cancelled_at timestamptz,
  PRIMARY KEY (list_id, issue_number),
  UNIQUE (list_id, position)
);

-- One claim of one ticket (spec 5.3). The key is the fixed idempotency key of
-- the ticket, so a ticket never gets a second claim. The claim, its run and
-- the run counter commit in one transaction, so a claim always has its run.
-- A retry of the owner moves `run_id` to the new run and adds 1 to `attempt`.
CREATE TABLE ticket_claims (
  repository text NOT NULL,
  issue_number integer NOT NULL CHECK (issue_number >= 1),
  -- The list that made the claim. The claim stays when the list closes, so a
  -- ticket in a newer list keeps its state and gets no second run.
  list_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'running'
    CHECK (state IN ('running', 'pr_open', 'needs_human', 'done')),
  -- RESTRICT, as in 0006_claim_tokens.sql: a deleted run must not reopen the
  -- ticket for a second run.
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE RESTRICT,
  attempt integer NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  -- Why the ticket needs a human. Only a claim at `needs_human` has one.
  reason text,
  -- The pull request of the run. It stays when the pull request closes with
  -- no merge, so the owner sees it on the `needs_human` claim.
  pr_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repository, issue_number),
  -- A claim is always for a pinned ticket of its list.
  FOREIGN KEY (list_id, issue_number)
    REFERENCES ticket_list_items (list_id, issue_number) ON DELETE RESTRICT,
  CONSTRAINT ticket_claims_reason_when_needs_human CHECK (
    (state = 'needs_human') = (reason IS NOT NULL)
  ),
  CONSTRAINT ticket_claims_pr_url_when_open CHECK (
    state NOT IN ('pr_open', 'done') OR pr_url IS NOT NULL
  )
);

-- The loop has one live run (spec 5.5): the claim checks for a `running` row.
CREATE INDEX ticket_claims_running_idx ON ticket_claims (state)
  WHERE state = 'running';

CREATE INDEX ticket_claims_run_idx ON ticket_claims (run_id);

-- One card of the owner for a blocker that closed with no merged pull request
-- (spec 5.4). Release marks the blocker done for this list. Cancel drops its
-- dependents from the list. A blocker has one card in a list: when it opens
-- and closes again, the same card asks again with a new version.
CREATE TABLE ticket_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id uuid NOT NULL REFERENCES ticket_lists (id) ON DELETE CASCADE,
  blocker_node_id text NOT NULL,
  blocker_repository text NOT NULL
    CHECK (blocker_repository ~ '^[^/\s]+/[^/\s]+$'),
  blocker_number integer NOT NULL CHECK (blocker_number >= 1),
  close_reason text NOT NULL
    CHECK (close_reason IN ('not_planned', 'duplicate', 'no_merged_pull_request')),
  -- `closed`: the card ended with no answer, for example when the blocker
  -- opened again or the list closed.
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'answered', 'closed')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  answer text CHECK (answer IN ('release', 'cancel')),
  answer_note text,
  answered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (list_id, blocker_node_id),
  -- Only an answered card has an answer. A card that asks again drops it.
  CONSTRAINT ticket_cards_answer_when_answered CHECK (
    (state = 'answered' AND answer IS NOT NULL AND answered_at IS NOT NULL)
    OR (state <> 'answered' AND answer IS NULL AND answered_at IS NULL
        AND answer_note IS NULL)
  )
);

CREATE INDEX ticket_cards_pending_idx ON ticket_cards (created_at)
  WHERE state = 'pending';
