-- Up Migration
-- When the service closed the spec issue of a list, so the console can say
-- when it closed. Null while the spec is open, and for a spec that someone
-- closed on GitHub before the service did.
ALTER TABLE ticket_lists
  ADD COLUMN spec_closed_at timestamptz;

-- Down Migration
ALTER TABLE ticket_lists
  DROP COLUMN spec_closed_at;
