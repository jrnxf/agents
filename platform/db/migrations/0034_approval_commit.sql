-- Up Migration
-- The approval of `pr.open` binds to the commit that the service imported
-- into its mirror (M4 spec 6.7). The row keeps the full SHA of that commit,
-- and the handler publishes only that commit. A card of an older service has
-- no commit, so its handler refuses, and the model calls again for a new card.
ALTER TABLE approvals ADD COLUMN commit_sha text
  CONSTRAINT approvals_commit_sha_full CHECK (commit_sha ~ '^[0-9a-f]{40}$');

-- The ids of the calls that took a use of a call approval. A read that runs
-- again after a stop finds the answer that its first attempt took, also when
-- the card has the id of another call (a repeat call with a new id).
ALTER TABLE approvals ADD COLUMN taken_by text[] NOT NULL DEFAULT '{}';
-- An answer taken before this column went to the call of the card, as the
-- older lookup assumed.
UPDATE approvals SET taken_by = ARRAY[tool_use_id]
  WHERE kind = 'call' AND uses > 0;
