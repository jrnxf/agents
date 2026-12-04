-- Up Migration
-- The owner can release a ticket at `needs_human` (ticket loop spec 5.3): the
-- loop lets go of it for good. The claim stays, so no list runs the ticket
-- again, and its list counts it as ended. Its dependents are not released:
-- they wait until a merged pull request closes the issue, or until the owner
-- releases it on the card of a close with no merge (spec 5.4).
ALTER TABLE ticket_claims
  DROP CONSTRAINT ticket_claims_state_check,
  ADD CONSTRAINT ticket_claims_state_check
    CHECK (state IN ('running', 'pr_open', 'needs_human', 'done', 'released'));
