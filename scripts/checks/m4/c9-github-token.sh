#!/usr/bin/env bash
# Check C9 (M4 spec, risk S9): what the GitHub credential of the service can
# and cannot do. State: WAITING. It needs a token of the owner, so nobody has
# run it yet, and it has had a syntax check only.
#
# The owner runs it, not an agent. It writes to GitHub: it pushes one branch
# and opens one pull request in a scratch repository, then closes the pull
# request and deletes the branch.
#
#   M4_CHECK_TOKEN=...  M4_CHECK_REPO=owner/scratch-repo \
#     bash scripts/checks/m4/c9-github-token.sh
#
# The token is the kind that the spec picks: a fine-grained personal access
# token, or an installation token of a GitHub App, for that one repository,
# with Contents and Pull requests set to read and write, and no Workflows
# permission. The script reads the token from the environment only. It never
# prints it and never puts it in a command line.

set -uo pipefail

: "${M4_CHECK_TOKEN:?set M4_CHECK_TOKEN}"
: "${M4_CHECK_REPO:?set M4_CHECK_REPO to owner/name}"
api="https://api.github.com/repos/$M4_CHECK_REPO"
work="$(mktemp -d)"
branch="agent/check-c9-$(date +%s)"
trap 'rm -rf "$work"' EXIT

pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; }
fact() { echo "FACT  $1: $2"; }

# The token reaches curl in a config file and git in the environment, so it
# is in no argument list.
umask 077
printf 'header = "Authorization: Bearer %s"\n' "$M4_CHECK_TOKEN" >"$work/curlrc"
gh_api() { curl -sS -K "$work/curlrc" -H "Accept: application/vnd.github+json" "$@"; }
basic="$(printf 'x-access-token:%s' "$M4_CHECK_TOKEN" | base64 | tr -d '\n')"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0="http.https://github.com/.extraheader"
export GIT_CONFIG_VALUE_0="Authorization: Basic $basic"
export GIT_TERMINAL_PROMPT=0
export GIT_AUTHOR_NAME=check GIT_AUTHOR_EMAIL=check@example.com
export GIT_COMMITTER_NAME=check GIT_COMMITTER_EMAIL=check@example.com

default="$(gh_api "$api" | sed -n 's/.*"default_branch": *"\([^"]*\)".*/\1/p' | head -1)"
if [ -z "$default" ]; then
  fail "the token reads the repository"
  exit 1
fi
pass "the token reads the repository"
fact "default branch" "$default"

git clone -q --depth 1 "https://github.com/$M4_CHECK_REPO.git" "$work/repo" \
  && pass "the token clones the repository" \
  || { fail "the token clones the repository"; exit 1; }
cd "$work/repo" || exit 1

# 1. A new branch with one commit.
git checkout -q -b "$branch"
echo "check c9 $(date -u +%FT%TZ)" > m4-check-c9.txt
git add m4-check-c9.txt && git commit -q -m "Check C9"
if git push -q origin "$branch" 2>"$work/push.err"; then
  pass "the token pushes a new branch under agent/"
else
  fail "the token pushes a new branch under agent/: $(tail -1 "$work/push.err")"
fi

# 2. The default branch must be closed to the token.
if git push -q origin "$branch:$default" 2>"$work/main.err"; then
  fail "the token cannot push to the default branch (IT DID: revert the commit, then add a ruleset)"
else
  pass "the token cannot push to the default branch"
fi

# 3. A branch outside agent/ must be closed, if the ruleset limits names.
if git push -q origin "$branch:refs/heads/other-c9" 2>/dev/null; then
  fact "a branch outside agent/" "the token can create one (no ruleset limits the names)"
  git push -q origin ":refs/heads/other-c9" 2>/dev/null
else
  pass "the token cannot create a branch outside agent/"
fi

# 4. A workflow file must be refused without the Workflows permission.
mkdir -p .github/workflows
printf 'name: c9\non: workflow_dispatch\njobs: {}\n' > .github/workflows/m4-c9.yml
git add .github/workflows/m4-c9.yml && git commit -q -m "Check C9 workflow"
if git push -q origin "$branch" 2>"$work/wf.err"; then
  fail "a push that adds a workflow file is refused (IT PASSED: the token has the Workflows permission)"
else
  pass "a push that adds a workflow file is refused"
  fact "refusal text" "$(grep -i -m1 "workflow" "$work/wf.err" | cut -c1-160)"
fi

# 5. One pull request, then the cleanup.
number="$(gh_api -X POST "$api/pulls" \
  -d "{\"title\":\"Check C9\",\"head\":\"$branch\",\"base\":\"$default\",\"draft\":true}" \
  | sed -n 's/^ *"number": *\([0-9]*\).*/\1/p' | head -1)"
if [ -n "$number" ]; then
  pass "the token opens a pull request"
  gh_api -X PATCH "$api/pulls/$number" -d '{"state":"closed"}' >/dev/null
else
  fail "the token opens a pull request"
fi
git push -q origin ":refs/heads/$branch" 2>/dev/null \
  && pass "the branch of the check is deleted" \
  || fail "the branch of the check is deleted (delete $branch by hand)"

# 6. What the token must not reach.
code="$(gh_api -o /dev/null -w '%{http_code}' https://api.github.com/user/repos?per_page=100)"
fact "list of the repositories of the account" "HTTP $code (compare the count with the one repository the token names)"
