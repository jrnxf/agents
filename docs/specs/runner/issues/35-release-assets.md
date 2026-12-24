# The runner release assets

Status: built in the pull request that adds this file. Spec section 5.18.

A machine that the Mac app adds over SSH needs a runner binary for its OS and CPU, and a way to check it before it runs. Before this issue, a release carried only the packed app as a `.tgz` file, so no machine could download a runner. Immutable releases are on for this repository, so a file cannot be added to a published release: the binaries must go in the call that makes the release.

## What it does

1. `scripts/build-runner.ts` takes `--target` more than once, and `--sums` writes `SHA256SUMS` in the out folder, in the format of `sha256sum`: the hash, two spaces, and the file name.
2. The Release workflow builds `agents-runner-linux-x64` and `agents-runner-linux-arm64` from the tag, with `--sums`, and the one `gh release create` call takes the `.tgz` file, the two binaries and `SHA256SUMS`. A rerun of a release that exists builds no binary.
3. The `runner-linux` job of CI builds both Linux targets with `--sums` and runs `sha256sum --strict -c SHA256SUMS`. The Release workflow runs only on a tag, so this job is the run that reaches the build on each pull request.

## Not in this issue

- The Mac binaries. They join the list only after a `darwin-arm64` binary built on Linux runs on a Mac: the pull request records `codesign -dv`, `service status --json`, a start until the runner serves its socket, and the extracted Claude Code with `--version`.
- The download and the check on the remote machine: the next pull request of the remote runner.
- A version bump, a tag and a release.

## Acceptance

- [x] The `runner-linux` job builds both Linux targets, `sha256sum --strict -c SHA256SUMS` passes, and the file has one line for each binary.
- [x] A `darwin-arm64` binary built on Linux has a code signature, and its results on a Mac are in the pull request.
