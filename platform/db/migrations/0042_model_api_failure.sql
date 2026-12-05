-- Up Migration
-- A run that the model API refused (a revoked token, a spend cap, a plan
-- limit) fails with its own kind, so the owner sees the cause and not a
-- schema failure. The CHECK of migration 0017 has the name that Postgres
-- gave it.
ALTER TABLE runs
  DROP CONSTRAINT runs_failure_kind_check,
  ADD CONSTRAINT runs_failure_kind_check CHECK (
    failure_kind IN (
      'start', 'init_tools', 'tool', 'result', 'model_api', 'process',
      'platform'
    )
  );
