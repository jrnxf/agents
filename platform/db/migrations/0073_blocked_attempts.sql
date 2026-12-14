-- Up Migration
-- Each time the sandbox or the policy blocked a run (blocked attempts spec):
-- a command that the image lacks, a host that the egress proxy refused, a
-- call that the policy hook denied, a command that the memory limit killed.
-- The service writes a row where it detects the block. A denial of the owner
-- stays in approvals, and the report reads it there.
CREATE TABLE blocked_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  agent_id text NOT NULL,
  kind text NOT NULL CHECK (
    kind IN ('missing_command', 'network_refused', 'policy_denied', 'memory_kill')
  ),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 300),
  detail text CHECK (length(detail) <= 300),
  -- Null for a line of the egress log, which names no call.
  tool_use_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The report reads a window of days.
CREATE INDEX blocked_attempts_created_at ON blocked_attempts (created_at);
CREATE INDEX blocked_attempts_run_id ON blocked_attempts (run_id);

-- Down Migration
DROP TABLE blocked_attempts;
