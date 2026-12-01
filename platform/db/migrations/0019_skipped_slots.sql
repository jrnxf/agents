-- Up Migration
-- A slot that the owner skipped leaves a record, as a slot that the service
-- missed does. `cause` says which one it is. For a skipped slot, `from_at` is
-- the time the owner set the skip and `to_at` is the time of the slot.
-- Rows from before this migration are all slots that the service missed.
ALTER TABLE missed_slots
  ADD COLUMN cause text NOT NULL DEFAULT 'down'
    CHECK (cause IN ('down', 'skipped'));
