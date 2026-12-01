#!/usr/bin/env bash
# Check C7 (M4 spec, risk S4): how commits leave the sandbox.
#
# The service holds the GitHub credential, and the workspace is under the
# control of the commands that ran in the sandbox. This check asks:
#
#   1. Does a git command that the service runs in the workspace run code
#      that the workspace supplies? (It must not, so the service must never
#      run git there.)
#   2. Can the service take the commits as a bundle file, into a bare
#      repository of its own, and push them, with no code of the workspace
#      running outside the sandbox?
#
# Usage: bash scripts/checks/m4/c7-git-handoff.sh
# It needs git and no network, no credential and no owner input. It works in
# a temp folder and removes it at the end.

set -euo pipefail

root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
marker="$root/ran-outside-the-sandbox"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=check GIT_AUTHOR_EMAIL=check@example.com
export GIT_COMMITTER_NAME=check GIT_COMMITTER_EMAIL=check@example.com

pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; failed=1; }
failed=0

# The remote stands for GitHub.
git init -q --bare -b main "$root/remote.git"
git clone -q "$root/remote.git" "$root/seed" 2>/dev/null
echo "one" > "$root/seed/file.txt"
git -C "$root/seed" add file.txt
git -C "$root/seed" commit -q -m "first"
git -C "$root/seed" push -q origin HEAD:main
base="$(git -C "$root/seed" rev-parse HEAD)"

# The workspace stands for the clone in the sandbox. A command in the
# sandbox made one commit, and also planted every hook and config key that
# makes git run a program.
git clone -q "$root/remote.git" "$root/workspace"
ws="$root/workspace"
git -C "$ws" checkout -q -b agent/run-1
echo "two" >> "$ws/file.txt"
git -C "$ws" commit -q -am "the work of the agent"
head="$(git -C "$ws" rev-parse HEAD)"
plant="touch '$marker'"
git -C "$ws" config core.fsmonitor "$plant; false"
git -C "$ws" config core.pager "$plant; cat"
git -C "$ws" config core.sshCommand "$plant; false"
git -C "$ws" config credential.helper "!$plant; false"
git -C "$ws" config uploadpack.packObjectsHook "$plant; exec"
for hook in pre-push post-commit pre-commit reference-transaction; do
  printf '#!/bin/sh\n%s\n' "$plant" > "$ws/.git/hooks/$hook"
  chmod +x "$ws/.git/hooks/$hook"
done

# The bundle is made in the sandbox. Code of the workspace may run here.
git -C "$ws" bundle create -q "$root/out.bundle" "$base..agent/run-1"
rm -f "$marker"

# From here, everything stands for the service, outside the sandbox.

# Path 2: the bundle file goes into a bare repository that the service made.
git init -q --bare -b main "$root/mirror.git"
mirror="$root/mirror.git"
git -C "$mirror" config transfer.fsckObjects true
git -C "$mirror" fetch -q "$root/remote.git" "refs/heads/main:refs/heads/main"
git -C "$mirror" bundle verify -q "$root/out.bundle" 2>/dev/null
git -C "$mirror" fetch -q "$root/out.bundle" \
  "refs/heads/agent/run-1:refs/incoming/run-1"
got="$(git -C "$mirror" rev-parse refs/incoming/run-1)"
[ "$got" = "$head" ] && pass "the bundle carried the commit" \
  || fail "the bundle carried the commit"
git -C "$mirror" merge-base --is-ancestor "$base" refs/incoming/run-1 \
  && pass "the commit descends from the base that the service cloned" \
  || fail "the commit descends from the base"
[ -z "$(git -C "$mirror" config --get core.fsmonitor || true)" ] \
  && [ ! -e "$mirror/hooks/pre-push" ] \
  && pass "the bundle carried no config and no hook" \
  || fail "the bundle carried no config and no hook"
git -C "$mirror" push -q "$root/remote.git" \
  "refs/incoming/run-1:refs/heads/agent/run-1"
pushed="$(git -C "$root/remote.git" rev-parse refs/heads/agent/run-1)"
[ "$pushed" = "$head" ] && pass "the service pushed the branch from its mirror" \
  || fail "the service pushed the branch from its mirror"
[ ! -e "$marker" ] && pass "no code of the workspace ran outside the sandbox" \
  || fail "no code of the workspace ran outside the sandbox"

# A bundle that does not build on the base must not pass the ancestor test.
git init -q -b main "$root/other"
echo "x" > "$root/other/x"
git -C "$root/other" add x
git -C "$root/other" commit -q -m "no shared history"
git -C "$root/other" bundle create -q "$root/other.bundle" main
if git -C "$mirror" fetch -q "$root/other.bundle" \
  "refs/heads/main:refs/incoming/other" 2>/dev/null \
  && git -C "$mirror" merge-base --is-ancestor "$base" refs/incoming/other \
    2>/dev/null; then
  fail "a bundle with no shared history fails the ancestor test"
else
  pass "a bundle with no shared history fails the ancestor test"
fi

# Path 1, last, because it is the unsafe one: the service runs git in the
# workspace.
rm -f "$marker"
git -C "$ws" status >/dev/null 2>&1 || true
if [ -e "$marker" ]; then
  echo "SHOWN git status in the workspace ran a program of the workspace"
else
  echo "NOTE  git status in the workspace ran no program on this git version"
fi
rm -f "$marker"
git -C "$ws" push -q origin agent/run-1:refs/heads/agent/run-2 \
  >/dev/null 2>&1 || true
if [ -e "$marker" ]; then
  echo "SHOWN git push from the workspace ran a program of the workspace"
else
  echo "NOTE  git push from the workspace ran no program on this git version"
fi

echo "git $(git --version | cut -d' ' -f3), $(uname -s)"
exit "$failed"
