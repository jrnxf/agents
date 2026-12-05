-- Up Migration
-- The Agent call of a step of a subagent (M4 8, E6): the tool use id of the
-- call that started the subagent. Null for a step of the main loop.
ALTER TABLE run_steps ADD COLUMN parent_tool_use_id text;
