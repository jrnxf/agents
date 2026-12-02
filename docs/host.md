# Run it on your own server

This page lists what a Linux server must provide to run agents all the time. The page calls that server the host. It also covers the install, the start, the update, the backups and the logs.

The host runs your project, not this repository. Your project is a folder with a `package.json` that depends on `@jrnxf/agents`, a `bun.lock`, and your agent files in `agents/`. Start it from [examples/starter](../examples/starter). The `agents` command of the package runs in the folder of your project and loads `./agents`. This page names no machine.

## What the host must provide

| Item | Requirement |
|---|---|
| Operating system | Linux on x86_64. Debian 13 is the tested family |
| Supervisor | systemd. It starts the service after a boot and restarts it after a crash |
| Bun | 1.4.3 or later. The tests run on 1.4.3 |
| Postgres | PostgreSQL 17, with a database and a role for the service. V1 needs no extension |
| Memory | 16 GiB. Plan for 1 GiB for each live agent process, plus the service and Postgres |
| Processors | 1 for each live agent process. The default limit is 4 live runs |
| Disk | Room for your project, `node_modules`, the data folder, the database and the sandbox image with its build cache (about 1.3 GB). Run history grows with each run |
| Time | A clock kept in sync, for example with `systemd-timesyncd`. Schedules and signed webhooks depend on it |
| Network in | The private network only. The browser and the phone reach the service there. No public path. The console has no login, see [Access to the console](#access-to-the-console) |
| HTTPS | A certificate that the phone trusts, on the origin of `PUBLIC_ORIGIN`. A reverse proxy on the host can end TLS |
| Network out | HTTPS to the Anthropic API. HTTPS to the push services of the browser vendors. SMTP to the mail server, if mail is on. HTTPS to each host on the egress list of an agent. For the build of the sandbox image, see [The sandbox](#the-sandbox) |
| Sandbox | Rootless Podman for the account, with cgroup v2. See [The sandbox](#the-sandbox) |
| Backup | A copy of the database, the env file and the data folder on another machine. See [Backups](#backups) |
| User account | One account with no login shell and no sudo. It owns the project, the data folder and the process |
| Data folder | A folder that the account owns, for example `/srv/agents/data`. It is the value of `DATA_DIR` |
| Secrets | In the environment of the service, from a file that only the account can read |

The service reads no file as a secret store. All secrets come from the environment. The `.env.example` of your project lists each variable. The starter has one.

## Access to the console

The console has no user login. Anyone who can reach it can read every run, its transcript and its store, start and cancel runs, and approve or deny tool calls. So protect it on the network:

- Keep `LISTEN_HOST` at its default, `127.0.0.1`. Then only a process on the host reaches the service.
- Put an authenticating reverse proxy in front of it, or a network ACL that lets in only the devices of the owner. The proxy also ends TLS for `PUBLIC_ORIGIN`.
- Never expose the port of the service, or the proxy without its check, to the internet.

## Claude credentials

Each agent uses one pool. The service gives its child process exactly one credential.

- Plan pool: set `CLAUDE_CODE_OAUTH_TOKEN`. Make it with `claude setup-token` under the plan login of the owner.
- API pool: set `ANTHROPIC_API_KEY`. The agent of [examples/daily-digest](../examples/daily-digest) uses this pool.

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

4. Put your project into `/srv/agents/app`, for example with a clone of its repository. The account must own it.
5. Install the dependencies. The package holds the built console, so there is no build step.

   ```
   cd /srv/agents/app
   sudo -u agents -H /usr/local/bin/bun install --frozen-lockfile
   ```

6. Copy the `.env.example` of your project to `/srv/agents/agents.env`. Fill each value. Set the mode to 0600 and the owner to the account.

   For phone notifications, make one VAPID key pair with the `web-push` package, which the app installs. Put the two keys in `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`, and a `mailto:` address in `VAPID_SUBJECT`. Make the pair once. A new pair ends every browser subscription.

   ```
   cd /srv/agents/app
   sudo -u agents -H /usr/local/bin/bun x web-push generate-vapid-keys
   ```
7. Apply the migrations as the account. The service also applies them at each start. Bun reads the environment file with `--env-file`. Do not `source` the file in a shell: the shell runs any command in it, and the secrets stay in the shell after the step.

   ```
   cd /srv/agents/app
   sudo -u agents /usr/local/bin/bun --env-file=/srv/agents/agents.env ./node_modules/.bin/agents migrate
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
   ExecStart=/usr/local/bin/bun ./node_modules/.bin/agents start
   Restart=on-failure
   TimeoutStopSec=90

   [Install]
   WantedBy=multi-user.target
   ```

   Set `ExecStart` to the real path of `bun` on the host. It runs the `agents` command of the package that your project installed. Do not use `bun x agents start`: if the install is missing, it fetches the npm package `agents`, which is not this app, and runs it with the secrets of the service.

9. Start it.

   ```
   sudo systemctl daemon-reload
   sudo systemctl enable --now agents
   ```

10. Open `PUBLIC_ORIGIN` in a browser on the private network. The Agents list must show your agents.

## The sandbox

An agent with a workspace runs its commands in a rootless Podman container, as the account of the service ([M4 spec](specs/m4-coding-agent.md), section 6). Set this up once, after the install.

1. Install the Debian 13 packages `podman` and `uidmap`. The tests run on Podman 5.4.2.

   ```
   sudo apt-get install podman uidmap
   ```

2. Give the account a range of sub-user ids and sub-group ids. No other account can use the same ids. The range must be inside the ids that the machine maps. An unprivileged container often maps only 65536 ids, and the range below fits there. It overlaps the ids that Debian gives to normal accounts (1000 to 60000). So first check that no account or group has an id in the range. These commands must print nothing:

   ```
   getent passwd | awk -F: '$3 >= 10000 && $3 <= 64999'
   getent group | awk -F: '$3 >= 10000 && $3 <= 64999'
   ```

   The sandbox writes files under these ids. An account with the same id would own them on the host.

   ```
   sudo usermod --add-subuids 10000-64999 --add-subgids 10000-64999 agents
   ```

   If the account ran Podman before it had a range, also run `podman system migrate` as the account.

3. Turn on linger. The user manager of the account then runs with no login.

   ```
   sudo loginctl enable-linger agents
   ```

4. Check that the `cpu`, `memory` and `pids` controllers are delegated to the account. The limits of a sandbox need them. If one is missing, add a `Delegate=` drop-in for `user@.service`.

   ```
   uid=$(id -u agents)
   cat /sys/fs/cgroup/user.slice/user-$uid.slice/user@$uid.service/cgroup.controllers
   ```

5. Build the sandbox image as the account. Podman keeps the images of each account apart, so an image that another account builds does not count.

   ```
   sudo -u agents -H env XDG_RUNTIME_DIR=/run/user/$(id -u agents) \
     sh -c 'cd /srv/agents/app && ./node_modules/.bin/agents sandbox build'
   ```

6. Check the image. The label `agents.tools` lists each installed tool and its version.

   ```
   sudo -u agents -H env XDG_RUNTIME_DIR=/run/user/$(id -u agents) \
     sh -c 'cd /tmp && podman image inspect --format "{{json .Labels}}" agents-sandbox:1'
   ```

7. Pull the image of the egress proxy as the account. The service runs Envoy from it for each run with an egress list. The digest must match `ENVOY_IMAGE` in `node_modules/@jrnxf/agents/platform/sandbox/egress.ts` of your project.

   ```
   sudo -u agents -H env XDG_RUNTIME_DIR=/run/user/$(id -u agents) \
     sh -c 'cd /tmp && podman pull docker.io/envoyproxy/envoy@sha256:8de97e654644827d62afdbf7e1d3dc9fee01a8690d410dd1c63a30dc6b6cecbb'
   ```

The image comes from `sandbox/Containerfile` of the package: Debian 13 with git, ripgrep, Bun, Node, `build-essential` and `socat`, each at a pinned version. The build needs HTTPS to Docker Hub, to the release downloads of GitHub and to `nodejs.org`. It needs HTTP to `snapshot.debian.org`. It uses the network of the host. A sandbox has no network. So the machine needs no `/dev/net/tun`.

The egress proxy uses the network of the host too. It listens only on a Unix socket in a folder for each run, which the sandbox mounts. Keep these folders on a disk, not on a tmpfs, so the folder of a run outlives a reboot. The data folder fits. The proxy reaches only the hosts on the list of the agent, on port 443, and never a private, loopback or link-local address. The sandbox tests of this repository need HTTPS to `registry.npmjs.org`.

The env file can set three limits and the instance of the sandboxes. Each has a default.

| Setting | Default | What it does |
|---|---|---|
| `SANDBOX_MEMORY_TOTAL_MB` | 8192 | The memory of all sandboxes that run. A run that does not fit stays queued. A run whose agent needs more than this fails at its start. |
| `SANDBOX_KEEP_DAYS` | 7 | The days that the volume of a failed or cancelled run stays. |
| `SANDBOX_MIN_FREE_DISK_GB` | 4 | The free disk of the container storage that a new run needs. 0 turns the check off. |
| `SANDBOX_INSTANCE` | `db-` and a hash of the host, port and name of the database | The value of the label `agents.instance` on each container, volume and egress proxy of this service. |

The service removes what runs left in Podman at its start and then each hour. It removes each sandbox and egress proxy with its own `agents.instance` label that its database does not know. It leaves an object with another label or with no label. So two services with their own databases can share one Podman account. A sandbox from before the label has none, and the sweeper does not remove it. Remove it by hand with `podman rm` and `podman volume rm` when its run has ended.

A deploy does not build the sandbox image or pull the proxy image. Build the image again after an update of `@jrnxf/agents` that changes `sandbox/Containerfile`. Pull the proxy image again after an update that changes `ENVOY_IMAGE`. While the proxy image is absent, a run with an egress list does not start, and the error gives the command to pull it. While the image is absent, no sandbox starts, and the error gives the command to build it.

On 2026-12-02, `bun run test:sandbox` ran on the host from a system unit, as the account, with no `XDG_RUNTIME_DIR`, as the service runs. 33 of its 34 tests passed. The sweeper test failed because the host has no Postgres programs (`initdb`): its database is on another machine. That test now skips when `initdb` is not on `PATH`.

The suite is in this repository, not in the package. To run it on a host in that context:

1. Clone this repository to a folder that the account owns. Check out the commit of the `@jrnxf/agents` version that your project installs, so that the suite tests the code and the images that the service runs.
2. Run `bun install` in that folder as the account.
3. Check that the sandbox image and the proxy image are in place, as in setup steps 5 to 7.
4. Run the suite from a system unit:

   ```
   sudo systemd-run --wait --pipe --collect --uid=agents --gid=agents \
     -p WorkingDirectory=/path/to/agents-checkout \
     -E HOME=/srv/agents -E PATH=/usr/local/bin:/usr/bin:/bin \
     bun run test:sandbox
   ```

## How the service stops

SIGTERM stops the queue, then stops the live runs. A live run stays in `running` in the database. The next start resumes it. The service exits in about 10 seconds. systemd waits up to 90 seconds before it kills the process. A kill with no stop is also safe. The next start recovers the runs from the database.

## Update

An update is a new commit of your project: a change of an agent, or a new version of `@jrnxf/agents` in its `package.json` and `bun.lock`. The deploy lives in your project, not in this repository. Never deploy a branch that is not merged.

A safe shape for the deploy:

1. CI of your project runs its type check, its tests and `agents check` on the merged commit. [examples/starter](../examples/starter) has such a workflow.
2. The host gets the commit, for example on a timer with a read-only deploy key. It installs the commit only if it descends from the commit that runs now, so a force push cannot install an older commit.
3. The host installs the commit in a new folder with `bun install --frozen-lockfile`. A failed install leaves the running version up.
4. The host switches to the new folder and restarts the service. The service applies new migrations at start.
5. The host checks that `GET /api/agents` answers. If it does not, the host goes back to the previous folder, or it logs the command that goes back. Each step writes its result to the journal of the host.

### Update by hand

A host with no automation can update by hand. Take a [backup](#backups) before each update: a migration does not go back.

In your project, on your own machine, move to the new version and check it. Name the version, because the starter pins an exact one.

```
bun add @jrnxf/agents@<new version>
bun run typecheck
bun test
./node_modules/.bin/agents check
```

Commit `package.json` and `bun.lock`, and merge the change. Then on the host:

```
cd /srv/agents/app
before=$(sudo -u agents git rev-parse HEAD)
sudo -u agents -H git pull --ff-only
sudo -u agents -H /usr/local/bin/bun install --frozen-lockfile
sudo -u agents -H /usr/local/bin/bun ./node_modules/.bin/agents check
sudo systemctl restart agents
curl -fsS --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:3000/api/agents
```

The service stays up until the restart. At its start, the new version applies its migrations, then serves. The last command must print your agents. Use the `LISTEN_HOST` and `LISTEN_PORT` of your env file. Then open the console, and check that live runs resumed.

If `bun install` or `agents check` fails, go back to the commit that runs. The service did not change.

```
sudo -u agents -H git reset --hard "$before"
sudo -u agents -H /usr/local/bin/bun install --frozen-lockfile
```

If you use sandboxes, run setup steps 5 to 7 of [The sandbox](#the-sandbox) again after an update of `@jrnxf/agents`. A build with no change in `sandbox/Containerfile` reuses its cache.

## Reset the database

Use this during development, for example after test runs that you do not want to keep. Run each command on the host as the account, in the folder of your project, with the service environment from `--env-file`, as in step 7 of the install. For example:

```
cd /srv/agents/app
sudo -u agents /usr/local/bin/bun --env-file=/srv/agents/agents.env ./node_modules/.bin/agents reset
```

- `./node_modules/.bin/agents reset` shows how many rows a reset deletes. It changes nothing.
- `./node_modules/.bin/agents reset --yes` deletes the run history: the runs with their steps, events, approvals and tool calls, the transcripts, the run numbers, the missed slots and the machine samples. The next run of each agent is #1. The cost totals start again at zero, because they come from the runs. The agent store, the phone subscriptions and the schedule controls stay. A schedule slot that already ran does not run again.
- `./node_modules/.bin/agents reset --all --yes` deletes every table and the job queue, then applies the migrations again. Stop the service first. The command refuses while the service runs.

Both forms refuse while a run is queued, running or waiting.

## Backups

Back up three things, and keep the copies on another machine. A copy on the same disk does not survive a lost disk.

- The database. It holds the agents' runs, transcripts, stores, budgets and phone subscriptions.
- The env file. It holds every secret. Keep its copy encrypted, for example in a password manager.
- The data folder (`DATA_DIR`). It holds the files of the Claude CLI and the working folder of each agent.

Dump the database in the custom format of `pg_dump`. The service can keep running. Run it as the `postgres` account over the local socket, so no password goes on the command line.

```
cd /tmp
sudo install -d -o postgres -g postgres -m 0700 /var/backups/agents
sudo -u postgres pg_dump --format=custom --dbname=agents \
  --file=/var/backups/agents/agents-$(date +%F).dump
```

Run it each day from a systemd timer, and copy the dumps off the host. In a crontab, write each `%` as `\%`: cron reads a bare `%` as a new line.

Test a restore now and then. Restore into a separate database, so the live one stays as it is:

```
cd /tmp
sudo -u postgres createdb agents_restore --owner agents
sudo -u postgres pg_restore --no-owner --role=agents --dbname=agents_restore \
  /var/backups/agents/agents-2026-12-01.dump
sudo -u postgres psql --dbname=agents_restore -c 'select count(*) from pgmigrations'
sudo -u postgres dropdb agents_restore
```

The count is the number of migrations of your version.

To restore for real, stop the service. Drop the `agents` database, and create it again with the `createdb` line of install step 3. Restore into it with the same `pg_restore` command and `--dbname=agents`. Then start the service.

## Logs

The service writes to standard output and standard error. systemd sends both to the journal.

```
journalctl -u agents --since "1 hour ago"
journalctl -u agents -f
```

Configuration errors name the variable and never print a value. The run history, the steps and the events are in the UI and in the database, not in the journal.

## Not in this repository

- Your agents and your project.
- Provisioning of the host.
- The timer and the off-host copy of the backups.
- The process supervisor unit as a managed file.
- The deploy of your project to the host.
- The reverse proxy and the certificate.
