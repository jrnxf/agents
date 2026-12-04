-- Up Migration
-- The runs of a ticket, by its repository and its issue (ticket loop spec
-- 5.3). The console reads the attempts of each ticket of a list, and a retry
-- reads the agents of its old runs. The expressions are those of the queries
-- in platform/db/tickets.ts, so a change there must change them here too.
CREATE INDEX runs_ticket_idx
  ON runs (lower(trigger_detail->>'repository'), (trigger_detail->>'issue'))
  WHERE trigger_kind = 'ticket';
