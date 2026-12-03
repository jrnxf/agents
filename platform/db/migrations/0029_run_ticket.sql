-- Up Migration
-- The ticket of a ticket run (ticket loop spec 5.3, M4 6.7 step 4): the issue
-- number and the attempt. The claim code of the service sets them, never the
-- model. `pr.open` names the branch after them and writes `Closes #<issue>`.
ALTER TABLE runs
  ADD COLUMN ticket_issue integer CHECK (ticket_issue >= 1),
  ADD COLUMN ticket_attempt integer CHECK (ticket_attempt >= 1),
  ADD CONSTRAINT runs_ticket_check
    CHECK ((ticket_issue IS NULL) = (ticket_attempt IS NULL));
