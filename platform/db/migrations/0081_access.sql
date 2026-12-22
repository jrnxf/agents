-- Up Migration
-- The access list of the hub (sign-in spec 5.10): one credential for each
-- paired device and each paired runner, and the pairings that made them. No
-- column holds a credential or a pairing code. Each table keeps only the
-- SHA-256 digest, in lowercase hex, so the hub has no secret it can give back
-- (sign-in spec rule 3).
CREATE TABLE access_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('device', 'runner')),
  -- The check by digest reads this unique index.
  digest text NOT NULL UNIQUE CHECK (digest ~ '^[0-9a-f]{64}$'),
  name text NOT NULL,
  client text NOT NULL
    CHECK (client IN ('browser', 'mac-app', 'phone-app', 'runner')),
  -- The runner id of a runner credential. One runner holds one credential.
  runner_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The device that made the pairing. Null for the host command line, and
  -- after the owner removes that device.
  created_by uuid REFERENCES access_credentials (id) ON DELETE SET NULL,
  -- The service writes the last use at most one time a minute.
  last_used_at timestamptz,
  last_address text,
  CONSTRAINT access_credentials_runner_kind
    CHECK ((kind = 'runner') = (runner_id IS NOT NULL)),
  CONSTRAINT access_credentials_client_kind
    CHECK ((kind = 'runner') = (client = 'runner'))
);

CREATE TABLE access_pairings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('device', 'runner')),
  digest text NOT NULL UNIQUE CHECK (digest ~ '^[0-9a-f]{64}$'),
  -- A removed device takes its pairings with it, so a pairing of a lost
  -- device stops working when the owner removes the device.
  created_by uuid REFERENCES access_credentials (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  -- The credential that the redeem made.
  used_by uuid REFERENCES access_credentials (id) ON DELETE SET NULL
);

-- The device that registered a push subscription. The removal of a device
-- deletes its push rows. A row from before sign-in has none.
ALTER TABLE push_subscriptions
  ADD COLUMN device_id uuid REFERENCES access_credentials (id) ON DELETE CASCADE;

-- The id of this hub. The service makes the one row at its first start, and
-- a runner checks the id in `welcome` (sign-in spec 5.8).
CREATE TABLE hub_identity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One row at most.
CREATE UNIQUE INDEX hub_identity_one ON hub_identity ((true));

-- Down Migration
DROP TABLE hub_identity;
ALTER TABLE push_subscriptions DROP COLUMN device_id;
DROP TABLE access_pairings;
DROP TABLE access_credentials;
