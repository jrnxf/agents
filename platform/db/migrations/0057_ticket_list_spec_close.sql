-- Up Migration
-- The close of the spec issue when its list ends (ticket loop spec 9). The
-- state keeps the work once per spec across ticks and restarts:
-- `commented` (the comment is posted, the close is not), `closed`, `kept`
-- (a sub-issue is not closed as completed) and `blocked` (GitHub refused the
-- write). Null: not yet tried. `kept` and `closed` end the work. The others
-- try again at the next tick.
ALTER TABLE ticket_lists
  ADD COLUMN spec_close_state text,
  ADD COLUMN spec_close_note text;

-- Down Migration
ALTER TABLE ticket_lists
  DROP COLUMN spec_close_note,
  DROP COLUMN spec_close_state;
