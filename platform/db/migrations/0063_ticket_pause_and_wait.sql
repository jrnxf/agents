-- Up Migration
-- The approval makes the tickets of a list ready, and a ticket needs no label
-- of its own (ticket loop spec 5.2, 2026-12-11).
-- `paused_at`: the owner paused the ticket in the console. The dispatcher
-- does not claim it. The pause holds only before its claim.
-- `wait_reason` and `checked_at`: what the last tick found. `checked_at` is
-- set when the dispatcher first read the ticket, and again each time the
-- reason changes. A null `wait_reason` with a `checked_at` means ready. A
-- null `checked_at` means that no tick read the ticket yet.
ALTER TABLE ticket_list_items
  ADD COLUMN paused_at timestamptz,
  ADD COLUMN wait_reason text,
  ADD COLUMN checked_at timestamptz;

-- Down Migration
ALTER TABLE ticket_list_items
  DROP COLUMN checked_at,
  DROP COLUMN wait_reason,
  DROP COLUMN paused_at;
