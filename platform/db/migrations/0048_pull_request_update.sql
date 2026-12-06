-- Up Migration
-- The PR update task (docs/specs/interactive-session.md 5.8, 6.3). The
-- workspace row keeps the GitHub record of its chat: the number of the pull
-- request, the commit on GitHub that the service wrote last (branch_head), and
-- the imported commit of the mirror whose tree that head holds
-- (pushed_commit). A copy for a follow-up or a step retry copies the three.
ALTER TABLE workspaces
  ADD COLUMN pull_request integer CHECK (pull_request > 0),
  ADD COLUMN branch_head text,
  ADD COLUMN pushed_commit text,
  ADD CONSTRAINT workspaces_pushed_check
    CHECK ((branch_head IS NULL) = (pushed_commit IS NULL));

-- One row before each move of a branch on GitHub. Recovery after a crash
-- compares the head of the branch with exact commits, never with a tree.
CREATE TABLE github_writes (
  run_id uuid NOT NULL,
  tool_use_id text NOT NULL,
  attempt integer NOT NULL CHECK (attempt >= 1),
  repository text NOT NULL,
  branch text NOT NULL CHECK (branch LIKE 'agent/%'),
  import_commit text NOT NULL,
  before_oid text, -- null: the create mode makes a new branch
  after_oid text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz,
  PRIMARY KEY (run_id, tool_use_id, attempt),
  FOREIGN KEY (run_id, tool_use_id)
    REFERENCES tool_calls (run_id, tool_use_id) ON DELETE CASCADE
);

-- The target that the card of pr.open showed: the repository, the branch,
-- the recorded head and the pull request. The handler refuses a call when the
-- workspace row no longer holds it.
ALTER TABLE approvals ADD COLUMN target json;
