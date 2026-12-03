-- Up Migration
-- The queue locks a job with the random id of its worker pool, not with the
-- worker id that the service stored here. The start found no job of a dead
-- process by these ids, so such a job stayed locked. The start now frees each
-- locked job by its lock id (platform/triggers/queue.ts), and this table has
-- no use.
DROP TABLE queue_workers;
