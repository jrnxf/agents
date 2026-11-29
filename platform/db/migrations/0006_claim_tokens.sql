-- Up Migration
-- Claims of schedule slots and webhook deliveries (spec 5.9).
--
-- 1. A claim gets a token. A job that gives its claim back must show the token,
--    so it cannot delete the claim of a later owner that took the slot over.
-- 2. The run of a claim can never go back to null. V1 has no way to delete a
--    run (a delete of run history needs the owner, spec 14). With `ON DELETE
--    SET NULL`, a deleted run would reopen its slot or delivery id, and a
--    repeat would start a second run for work that already ran. `RESTRICT`
--    refuses the delete instead. A future retention feature must remove the
--    claim in the same step, on purpose.

ALTER TABLE schedule_slots
  ADD COLUMN claim_token uuid NOT NULL DEFAULT gen_random_uuid(),
  DROP CONSTRAINT schedule_slots_run_id_fkey,
  ADD CONSTRAINT schedule_slots_run_id_fkey
    FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE RESTRICT;

ALTER TABLE webhook_deliveries
  ADD COLUMN claim_token uuid NOT NULL DEFAULT gen_random_uuid(),
  DROP CONSTRAINT webhook_deliveries_run_id_fkey,
  ADD CONSTRAINT webhook_deliveries_run_id_fkey
    FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE RESTRICT;
