# Host

This page lists what the host must provide. The host is outside this repository, so this page names no machine. It also covers the install, the start, the update and the logs.

## What the host must provide

| Item | Requirement |
|---|---|
| Operating system | Linux on x86_64. Debian 13 is the tested family |
| Supervisor | systemd. It starts the service after a boot and restarts it after a crash |
| Bun | 1.4.3 or later. The tests run on 1.4.3 |
| Postgres | PostgreSQL 17, with a database and a role for the service. V1 needs no extension |
| Memory | 16 GiB. Plan for 1 GiB for each live agent process, plus the service and Postgres |
| Processors | 1 for each live agent process. The default limit is 4 live runs |
| Disk | Room for the repository, `node_modules`, the data folder and the database. Run history grows with each run |
| Time | A clock kept in sync, for example with `systemd-timesyncd`. Schedules and signed webhooks depend on it |
| Network in | The private network only. The browser and the phone reach the service there. No public path |
| HTTPS | A certificate that the phone trusts, on the origin of `PUBLIC_ORIGIN`. A reverse proxy on the host can end TLS |
| Network out | HTTPS to the Anthropic API. HTTPS to the push services of the browser vendors. SMTP to the mail server, if mail is on |
| Backup | A backup of the database. It lives outside this repository |
| User account | One account with no login shell and no sudo. It owns the repository, the data folder and the process |
| Data folder | A folder that the account owns, for example `/srv/agents/data`. It is the value of `DATA_DIR` |
| Secrets | In the environment of the service, from a file that only the account can read |

The service reads no file as a secret store. All secrets come from the environment. See `.env.example` for each variable.

## Claude credentials

Each agent uses one pool. The service gives its child process exactly one credential.

- Plan pool: set `CLAUDE_CODE_OAUTH_TOKEN`. Make it with `claude setup-token` under the plan login of the owner.
- API pool: set `ANTHROPIC_API_KEY`. The `daily-digest` agent uses this pool.

A run fails at its start if its pool has no credential.

## Install

1. Create the account and the data folder.

   ```
   sudo useradd --system --create-home --home-dir /srv/agents --shell /usr/sbin/nologin agents
   sudo install -d -o agents -g agents -m 0750 /srv/agents/data
   ```

2. Install PostgreSQL 17 and Bun 1.4.3 or later.
3. Create the database and the role. Give the role a password.

   ```
   sudo -u postgres createuser agents --pwprompt
   sudo -u postgres createdb agents --owner agents
   ```

4. Clone the repository into `/srv/agents/app` and check out `main`.
5. Install the dependencies and build the UI.

   ```
   cd /srv/agents/app
   bun install --frozen-lockfile
   bun run build
   ```

6. Copy `.env.example` to `/srv/agents/agents.env`. Fill each value. Set the mode to 0600 and the owner to the account.

   For phone notifications, make one VAPID key pair with the `web-push` package of the repository. Put the two keys in `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`, and a `mailto:` address in `VAPID_SUBJECT`. Make the pair once. A new pair ends every browser subscription.

   ```
   cd /srv/agents/app
   bun x web-push generate-vapid-keys
   ```
7. Apply the migrations. The service also applies them at each start.

   ```
   cd /srv/agents/app
   set -a && . /srv/agents/agents.env && set +a
   bun run db:migrate
   ```

8. Create `/etc/systemd/system/agents.service`.

   ```
   [Unit]
   Description=Agents platform
   After=network-online.target postgresql.service
   Wants=network-online.target

   [Service]
   User=agents
   WorkingDirectory=/srv/agents/app
   EnvironmentFile=/srv/agents/agents.env
   ExecStart=/usr/local/bin/bun run start
   Restart=on-failure
   TimeoutStopSec=90

   [Install]
   WantedBy=multi-user.target
   ```

   Set `ExecStart` to the real path of `bun` on the host.

9. Start it.

   ```
   sudo systemctl daemon-reload
   sudo systemctl enable --now agents
   ```

10. Open `PUBLIC_ORIGIN` in a browser on the private network. The Agents list must show.

## How the service stops

SIGTERM stops the queue, then stops the live runs. A live run stays in `running` in the database. The next start resumes it. The service exits in about 10 seconds. systemd waits up to 90 seconds before it kills the process. A kill with no stop is also safe. The next start recovers the runs from the database.

## Update

A merge to `main` deploys itself. Never deploy a branch that is not merged.

1. The workflow `.github/workflows/deploy.yml` runs `bun run check` on the merged commit.
2. When the check passes, the workflow moves the `deploy` branch to that commit. The move is fast-forward only. The workflow never reaches the host.
3. The host pulls `deploy` on a timer, with its read-only deploy key. It installs the commit only if the commit is on `main` and descends from the commit that runs now.
4. The host builds the commit in a new folder: `bun install --frozen-lockfile`, then `bun run build`. A failed build leaves the running version up.
5. The host switches to the new folder and restarts the service. The service applies new migrations at start.
6. The host checks that `GET /api/agents` answers. If it does not, the host goes back to the previous folder.

The workflow cannot see the host, so its run is green once `deploy` moves. The result of the deploy is in the journal of the host. The host side lives outside this repository.

A host with no timer can deploy by hand: check out the commit on `deploy`, run steps 4 and 5, then open the UI. Check that live runs resumed and the Agents list shows.

## Reset the database

Use this during development, for example after test runs that you do not want to keep. Run each command on the host as the account, with the service environment loaded.

- `bun run db:reset` shows how many rows a reset deletes. It changes nothing.
- `bun run db:reset --yes` deletes the run history: the runs with their steps, events, approvals and tool calls, the transcripts, the run numbers, the missed slots and the machine samples. The next run of each agent is #1. The cost totals start again at zero, because they come from the runs. The agent store, the phone subscriptions and the schedule controls stay. A schedule slot that already ran does not run again.
- `bun run db:reset --all --yes` deletes every table and the job queue, then applies the migrations again. Stop the service first. The command refuses while the service runs.

Both forms refuse while a run is queued, running or waiting.

## Logs

The service writes to standard output and standard error. systemd sends both to the journal.

```
journalctl -u agents --since "1 hour ago"
journalctl -u agents -f
```

Configuration errors name the variable and never print a value. The run history, the steps and the events are in the UI and in the database, not in the journal.

## Not in this repository

- Provisioning of the host.
- Backups of Postgres.
- The process supervisor unit as a managed file.
- The timer and the script that pull `deploy` on the host.
- The reverse proxy and the certificate.
