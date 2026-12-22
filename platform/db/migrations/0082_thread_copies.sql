-- Up Migration
-- The copy of the threads of each runner, and the mailbox of the hub
-- (docs/specs/hub-copy/spec.md 5.5). The runner owns its threads. The hub
-- keeps a copy that follows the log of the runner and never leads it, by the
-- pure rules of chat/protocol/copy.ts. The json columns keep the text that
-- the runner sent, as run_events does.

-- One row for each runner that ever opened a line.
CREATE TABLE hub_runners (
  id text PRIMARY KEY,
  name text NOT NULL,
  -- The protocol version of the line, from `welcome`.
  version integer NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  heard_at timestamptz NOT NULL DEFAULT now(),
  -- The last `machine` frame of the runner.
  machine json,
  removed_at timestamptz
);

-- The cursor of the list stream. Each write of a copy takes the next value.
CREATE SEQUENCE thread_copy_changes;

-- One row for each copied thread.
CREATE TABLE thread_copies (
  thread_id uuid PRIMARY KEY,
  runner_id text NOT NULL REFERENCES hub_runners (id),
  log_id text NOT NULL,
  -- The last entry that the copy holds, or 0.
  seq integer NOT NULL DEFAULT 0 CHECK (seq >= 0),
  -- The summary of the last `index` frame.
  summary json NOT NULL,
  -- The last `state` frame, and the `seq` that it belongs to. A state with
  -- a lower `seq` is old, and the hub drops it.
  state json,
  state_seq integer NOT NULL DEFAULT 0 CHECK (state_seq >= 0),
  -- The facts of the log that the hub works out (spec 5.6). Null: the hub
  -- does not say.
  gaps json,
  change bigint NOT NULL DEFAULT nextval('thread_copy_changes'),
  -- The owner deleted the thread. The row stays 30 days, so a list cursor
  -- can still give `thread.gone`. It holds no entry.
  gone_at timestamptz
);
ALTER SEQUENCE thread_copy_changes OWNED BY thread_copies.change;
CREATE INDEX thread_copies_change ON thread_copies (change);
CREATE INDEX thread_copies_runner ON thread_copies (runner_id);

-- The highest `change` of a gone row that the hub removed after its 30 days,
-- or 0. A list cursor lower than it gets `reset`: the reader may have missed
-- the `thread.gone` of that row. One row.
CREATE TABLE thread_copy_purged (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  change bigint NOT NULL DEFAULT 0
);
INSERT INTO thread_copy_purged DEFAULT VALUES;

-- One row for each entry of a copy.
CREATE TABLE thread_entries (
  thread_id uuid NOT NULL REFERENCES thread_copies (thread_id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq > 0),
  -- The time in ms on the clock of the runner.
  at bigint NOT NULL,
  turn text,
  type text NOT NULL,
  event json NOT NULL,
  -- The fields of the entry that this hub does not know, from a newer
  -- runner (protocol rule 7). Null when it has none.
  extra json,
  PRIMARY KEY (thread_id, seq)
);
-- The starts of the turns, for `tail` and `history`: the first `seq` of
-- each `turn` (protocol spec 5.13).
CREATE INDEX thread_entries_turn ON thread_entries (thread_id, turn, seq);

-- The commands that wait for a runner. An accepted command and one that its
-- sender took back leave the table, as they leave the mailbox of
-- chat/protocol/mailbox.ts.
CREATE TABLE mailbox_commands (
  id uuid PRIMARY KEY,
  -- No reference: a `thread.create` names a thread that has no copy yet.
  thread_id uuid NOT NULL,
  runner_id text NOT NULL REFERENCES hub_runners (id),
  command json NOT NULL,
  state text NOT NULL CHECK (state IN ('waiting', 'sent', 'refused')),
  -- The refusal of the runner, for a refused command.
  reason json CHECK ((state = 'refused') = (reason IS NOT NULL)),
  -- The time in ms on the clock of the hub when the command came.
  at bigint NOT NULL,
  sent_at timestamptz,
  -- The device that sent the command: the id of its access credential
  -- (sign-in spec). No reference: the sign-in tables come in their own
  -- migration.
  device_id uuid,
  -- The order in which the commands came.
  position bigserial NOT NULL UNIQUE
);
CREATE INDEX mailbox_commands_runner ON mailbox_commands (runner_id, position);

-- The seen mark of the hub: the last `seq` that the owner saw. It only grows.
CREATE TABLE thread_seen (
  thread_id uuid PRIMARY KEY REFERENCES thread_copies (thread_id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq >= 0)
);

-- The files that the entries name. The bytes are in the data folder, at
-- hub-files/<sha256>.
CREATE TABLE hub_files (
  sha256 text PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes bigint NOT NULL CHECK (bytes >= 0),
  media_type text NOT NULL,
  name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Down Migration
DROP TABLE hub_files;
DROP TABLE thread_seen;
DROP TABLE mailbox_commands;
DROP TABLE thread_entries;
DROP TABLE thread_copy_purged;
DROP TABLE thread_copies;
DROP TABLE hub_runners;
