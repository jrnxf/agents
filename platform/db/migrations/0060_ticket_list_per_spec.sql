-- Up Migration
-- A spec has one approved list at a time, not a repository (ticket loop spec
-- 5.1). Two specs of one repository can each have an open list, so a second
-- labeled spec gets its list at once and does not wait for the first one to
-- end. The approval of a new list of a spec closes the old list of that spec
-- only, in the same transaction.
DROP INDEX ticket_lists_one_approved_idx;

CREATE UNIQUE INDEX ticket_lists_one_approved_idx
  ON ticket_lists (repository, spec_issue)
  WHERE state = 'approved';

-- Down Migration
-- The down step fails while a repository has two approved lists. Close all
-- but one of them first.
DROP INDEX ticket_lists_one_approved_idx;

CREATE UNIQUE INDEX ticket_lists_one_approved_idx ON ticket_lists (repository)
  WHERE state = 'approved';
