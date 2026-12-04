-- Up Migration
-- A ticket that changed since the approval of its list stops (ticket loop
-- spec 5.1, criterion 70): its title, body or blockers differ from the pinned
-- ones, or GitHub no longer has the issue. The dispatcher writes the stop and
-- its reason, and the console shows "changed since approval". The stop holds
-- for the list: the ticket runs again only from a new list that the owner
-- approves with the new text.
ALTER TABLE ticket_list_items
  ADD COLUMN stopped_at timestamptz,
  ADD COLUMN stop_reason text,
  ADD CONSTRAINT ticket_list_items_reason_when_stopped CHECK (
    (stopped_at IS NULL) = (stop_reason IS NULL)
  );
