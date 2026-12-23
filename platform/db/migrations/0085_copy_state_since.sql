-- Up Migration
-- The time that the state of a copied thread got its name, from the `since`
-- of the `state` frame (thread protocol spec 5.17). The runner sets it on its
-- own clock, so the hub never uses the time that the frame came. Null: the
-- frame had none.
ALTER TABLE thread_copies ADD COLUMN state_since bigint;

-- Down Migration
ALTER TABLE thread_copies DROP COLUMN state_since;
