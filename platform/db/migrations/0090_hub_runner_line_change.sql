-- Up Migration
-- The `change` of the last open or close of the line of a runner (hub copy
-- issue 13). A list stream that comes back with a cursor sends each copy of
-- a runner whose line changed after that cursor again, so it learns a line
-- state that changed while it was away. One row takes the value, never the
-- copies of the runner.
ALTER TABLE hub_runners ADD COLUMN line_change bigint NOT NULL DEFAULT 0;

-- Down Migration
ALTER TABLE hub_runners DROP COLUMN line_change;
