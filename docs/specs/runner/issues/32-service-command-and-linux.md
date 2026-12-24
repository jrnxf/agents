# The service command and a runner on Linux

Status: built in the pull request that adds this file. Spec section 5.18.

A machine that the Mac app adds over SSH has no Mac app to install the runner. The runner binary must install itself as a user service there, on macOS and on Linux, with no sudo. Before this issue, the runner ran only on macOS: the data and log folders were Mac paths, each binary held the Claude Code of macOS, and on Linux the keep-awake started a shell once a second for as long as the runner ran, because Linux has no `pmset`.

## What it does

1. `agents-runner service install|remove|status [--json]` (`runner/service/cli.ts`, a branch in `runner/main.ts`). On macOS it drives the launch agent of issue 07. On Linux it drives a systemd user unit (`runner/systemd/unit.ts`). `--json` prints one JSON line for the Mac app. Only a compiled runner installs itself.
2. The Linux folders follow the XDG base directory spec (`runner/launchd/paths.ts`): `~/.local/share/agents/runner` and `~/.local/state/agents/logs` by default. The Mac paths do not change.
3. `scripts/build-runner.ts` builds `linux-x64` and `linux-arm64`, each with the glibc Claude Code package of `bun.lock`. The Mac targets keep their names.
4. The keep-awake starts no process off macOS (`runner/awake/keep-awake.ts`).
5. A thread may not write the `systemd`, `environment.d` and `autostart` folders of the config home (`runner/drivers/claude/later-run.ts`), the Linux twin of the launch agents folder of issue 26.

## Not in this issue

- The release assets of the Linux binaries and their checksums: the next pull request of the remote runner.
- The SSH add in the Mac app, the probe, the host key step and the tunnel: later pull requests.
- A musl system such as Alpine, and Windows.
- Linger: the command reports it and does not turn it on.

## Acceptance

- [x] A test that fails on the old code: a Linux keep-awake starts no process in 3s (`runner/awake/keep-awake.test.ts`). On the old code it started 3.
- [x] The unit quotes a path with a space, a `%` and a `$`, and holds no `Environment=` line. A second install leaves one unit and restarts the runner (`runner/systemd/unit.test.ts`).
- [x] A thread cannot write a systemd user unit, an `environment.d` file or an autostart entry (`runner/drivers/claude/later-run.test.ts`).
- [x] The `runner-linux` job of CI builds the `linux-x64` binary, runs `service status --json`, starts the runner until it serves its socket, and runs the extracted Claude Code with `--version`.
