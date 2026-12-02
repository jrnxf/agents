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
| Disk | Room for the repository, `node_modules`, the data folder, the database and the sandbox image with its build cache (about 1.3 GB). Run history grows with each run |
| Time | A clock kept in sync, for example with `systemd-timesyncd`. Schedules and signed webhooks depend on it |
| Network in | The private network only. The browser and the phone reach the service there. No public path |
| HTTPS | A certificate that the phone trusts, on the origin of `PUBLIC_ORIGIN`. A reverse proxy on the host can end TLS |
| Network out | HTTPS to the Anthropic API. HTTPS to the push services of the browser vendors. SMTP to the mail server, if mail is on. HTTPS to each host on the egress list of an agent. For the build of the sandbox image, see [The sandbox](#the-sandbox) |
| Sandbox | Rootless Podman for the account, with cgroup v2. See [The sandbox](#the-sandbox) |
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

## The sandbox

An agent with a workspace runs its commands in a rootless Podman container, as the account of the service ([M4 spec](specs/m4-coding-agent.md), section 6). Set this up once, after the clone of the install.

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
     sh -c 'cd /srv/agents/app && bun run sandbox:build'
   ```

6. Check the image. The label `agents.tools` lists each installed tool and its version.

   ```
   sudo -u agents -H env XDG_RUNTIME_DIR=/run/user/$(id -u agents) \
     sh -c 'cd /tmp && podman image inspect --format "{{json .Labels}}" agents-sandbox:1'
   ```

7. Pull the image of the egress proxy as the account. The service runs Envoy from it for each run with an egress list. The digest must match `ENVOY_IMAGE` in `platform/sandbox/egress.ts`.

   ```
   sudo -u agents -H env XDG_RUNTIME_DIR=/run/user/$(id -u agents) \
     sh -c 'cd /tmp && podman pull docker.io/envoyproxy/envoy@sha256:8de97e654644827d62afdbf7e1d3dc9fee01a8690d410dd1c63a30dc6b6cecbb'
   ```

The image comes from `sandbox/Containerfile`: Debian 13 with git, ripgrep, Bun, Node, `build-essential` and `socat`, each at a pinned version. The build needs HTTPS to Docker Hub, to the release downloads of GitHub and to `nodejs.org`. It needs HTTP to `snapshot.debian.org`. It uses the network of the host. A sandbox has no network. So the machine needs no `/dev/net/tun`.

The egress proxy uses the network of the host too. It listens only on a Unix socket in a folder for each run, which the sandbox mounts. Keep these folders on a disk, not on a tmpfs, so the folder of a run outlives a reboot. The data folder fits. The proxy reaches only the hosts on the list of the agent, on port 443, and never a private, loopback or link-local address. `bun run test:sandbox` needs HTTPS to `registry.npmjs.org`.

The env file can set three limits and the instance of the sandboxes. Each has a default.

| Setting | Default | What it does |
|---|---|---|
| `SANDBOX_MEMORY_TOTAL_MB` | 8192 | The memory of all sandboxes that run. A run that does not fit stays queued. A run whose agent needs more than this fails at its start. |
| `SANDBOX_KEEP_DAYS` | 7 | The days that the volume of a failed or cancelled run stays. |
| `SANDBOX_MIN_FREE_DISK_GB` | 4 | The free disk of the container storage that a new run needs. 0 turns the check off. |
| `SANDBOX_INSTANCE` | `db-` and a hash of the host, port and name of the database | The value of the label `agents.instance` on each container, volume and egress proxy of this service. |

The service removes what runs left in Podman at its start and then each hour. It removes each sandbox and egress proxy with its own `agents.instance` label that its database does not know. It leaves an object with another label or with no label. So two services with their own databases can share one Podman account. A sandbox from before the label has none, and the sweeper does not remove it. Remove it by hand with `podman rm` and `podman volume rm` when its run has ended.

The deploy on the host builds the image and pulls the proxy image by itself (see [Update](#update)). So steps 5 to 7 are for a host with no deploy timer. Steps 1 to 4 stay manual on every host. The deploy does not check the sub-id range, linger or the delegated controllers. A host with no deploy timer builds the image again after a merge that changes a file in `sandbox/`, and pulls the proxy image again after a merge that changes `ENVOY_IMAGE`. While the proxy image is absent, a run with an egress list does not start, and the error gives the command to pull it. While the image is absent, no sandbox starts, and the error gives the command to build it.

On 2026-12-02, `bun run test:sandbox` ran on the host from a system unit, as the account, with no `XDG_RUNTIME_DIR`, as the service runs. 33 of its 34 tests passed. The sweeper test failed because the host has no Postgres programs (`initdb`): its database is on another machine. A test that needs them skips on such a host. To run the suite in that context:

```
sudo systemd-run --wait --pipe --collect --uid=agents --gid=agents \
  -p WorkingDirectory=/srv/agents/app \
  -E HOME=/srv/agents -E PATH=/usr/local/bin:/usr/bin:/bin \
  bun run test:sandbox
```

## How the service stops

SIGTERM stops the queue, then stops the live runs. A live run stays in `running` in the database. The next start resumes it. The service exits in about 10 seconds. systemd waits up to 90 seconds before it kills the process. A kill with no stop is also safe. The next start recovers the runs from the database.

## Update

A merge to `main` deploys itself. Never deploy a branch that is not merged.

1. The workflow `.github/workflows/deploy.yml` runs `bun run check` on the merged commit.
2. When the check passes, the workflow moves the `deploy` branch to that commit. The move is fast-forward only. The workflow never reaches the host.
3. The host pulls `deploy` on a timer, with its read-only deploy key. It installs the commit only if the commit is on `main` and descends from the commit that runs now.
4. The host builds the commit in a new folder: `bun install --frozen-lockfile`, then `bun run build`. A failed build leaves the running version up.
5. The host makes the images of the commit ready, as the account. It builds the sandbox image (`bun run sandbox:build`) when the image is absent or the `sandbox/` folder changed since the last build. It pulls `ENVOY_IMAGE` when that image is absent. A failed build or pull leaves the running version up with its own image. A build that passes moves the tag `agents-sandbox:1` at once, so the running version starts its next sandboxes from the new image until step 6.
6. The host switches to the new folder and restarts the service. The service applies new migrations at start.
7. The host checks that `GET /api/agents` answers. If it does not, the host goes back to the previous folder and builds the sandbox image of that folder again. If that build fails, the host tries again on its next timer run. Until then, the previous version starts its sandboxes from the image of the failed commit.

Two rulesets guard the branches. "Protect main and deploy" refuses a deletion or a force push of `main` and `deploy`. "Restrict updates on main" lets only a repository admin update `main`, so a writer with no admin role, such as a GitHub App token, cannot push or merge to it. `deploy` stays open to fast-forward moves, so the workflow's token can still move it, but the host installs only a commit that is on `main`.

The workflow cannot see the host, so its run is green once `deploy` moves. The result of the deploy is in the journal of the host. The host side lives outside this repository. Steps 3 to 7 describe what it does, not how.

A host with no timer can deploy by hand: check out the commit on `deploy`, run steps 4 to 6, then open the UI. For step 5 by hand, build the image after a change in `sandbox/`, and pull the proxy image after a change to `ENVOY_IMAGE`, with the commands of setup steps 5 and 7. Check that live runs resumed and the Agents list shows.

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
