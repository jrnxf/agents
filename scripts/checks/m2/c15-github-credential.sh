#!/usr/bin/env bash
# Check C15 (M2 spec, risk W7): what the GitHub credential of the read tools
# can read, and what is closed to it.
#
# The permission table of GitHub lists no check-run endpoint for a
# fine-grained personal token, and lists them for a GitHub App. This check
# measures it with the real credential.
#
#   Must work:   the repository, a commit with its files, a compare of two
#                commits, the workflow runs, the jobs of a run, a job log.
#   Recorded:    the check runs of a commit (the docs say an App token can
#                read them and a fine-grained personal token cannot).
#   Must fail:   a read of a repository that the credential does not name,
#                and a read of the webhooks.
#   Opt-in:      C15_WRITE_PROBE=1 tries a commit comment. GitHub lets
#                Contents: read create one (spec F25), and the run on
#                2026-11-30 got a 201. A read token cannot delete the comment,
#                so the probe is off by default and prints the id to delete.
#
# Usage:
#   GH_CHECK_TOKEN=... bash scripts/checks/m2/c15-github-credential.sh OWNER/REPO OTHER_OWNER/OTHER_PRIVATE_REPO
#
# With the App of spec 5.4, github-app-token.sh mints the installation token:
#   GH_CHECK_TOKEN="$(GITHUB_APP_ID=... GITHUB_APP_KEY_FILE=path/to/key.pem \
#     bash scripts/checks/m2/github-app-token.sh install OWNER/REPO)" \
#     bash scripts/checks/m2/c15-github-credential.sh OWNER/REPO OTHER/REPO
#
# It needs the owner: GH_CHECK_TOKEN holds the fine-grained token, or an
# installation token of the App. The script never prints it.

set -euo pipefail

repo="${1:?usage: c15-github-credential.sh OWNER/REPO OTHER/REPO}"
other="${2:?give a second, private repository that the credential must not read}"
: "${GH_CHECK_TOKEN:?set GH_CHECK_TOKEN}"
api="https://api.github.com"

call() { # method, path, [data] -> prints the status code, body to $out
  local method="$1" path="$2" data="${3:-}"
  curl -sS -L -m 30 -o "$out" -w '%{http_code}' -X "$method" "$api/$path" \
    -H "authorization: Bearer $GH_CHECK_TOKEN" \
    -H 'accept: application/vnd.github+json' \
    -H 'x-github-api-version: 2022-11-28' \
    ${data:+--data "$data"}
}

out="$(mktemp)"
trap 'rm -f "$out"' EXIT
expect() { # label, wanted (ok|closed|record), status
  local verdict="RECORD"
  case "$2" in
    ok) [[ "$3" =~ ^2 ]] && verdict="PASS" || verdict="FAIL" ;;
    closed) [[ "$3" =~ ^(403|404)$ ]] && verdict="PASS" || verdict="FAIL" ;;
  esac
  echo "$verdict  $1: $3"
}

expect "read the repository" ok "$(call GET "repos/$repo")"
sha="$(curl -sS -m 30 "$api/repos/$repo/commits?per_page=2" -H "authorization: Bearer $GH_CHECK_TOKEN" | jq -r '.[0].sha')"
base="$(curl -sS -m 30 "$api/repos/$repo/commits?per_page=2" -H "authorization: Bearer $GH_CHECK_TOKEN" | jq -r '.[1].sha')"
expect "read a commit with its files" ok "$(call GET "repos/$repo/commits/$sha")"
expect "compare two commits" ok "$(call GET "repos/$repo/compare/$base...$sha")"
expect "list workflow runs" ok "$(call GET "repos/$repo/actions/runs?per_page=1")"
run_id="$(jq -r '.workflow_runs[0].id // empty' "$out")"
if [ -n "$run_id" ]; then
  expect "list the jobs of a run" ok "$(call GET "repos/$repo/actions/runs/$run_id/jobs")"
  job_id="$(jq -r '.jobs[0].id // empty' "$out")"
  [ -n "$job_id" ] && expect "download a job log (410 means GitHub removed it)" record "$(call GET "repos/$repo/actions/jobs/$job_id/logs")"
fi
expect "list the check runs of a commit" record "$(call GET "repos/$repo/commits/$sha/check-runs")"
expect "list the commit statuses" record "$(call GET "repos/$repo/commits/$sha/status")"

if [ "${C15_WRITE_PROBE:-0}" = 1 ]; then
  status="$(call POST "repos/$repo/commits/$sha/comments" '{"body":"check C15"}')"
  expect "write a commit comment (Contents: read allows it, F25)" record "$status"
  if [[ "$status" =~ ^2 ]]; then
    comment_id="$(jq -r '.id' "$out")"
    delete_status="$(call DELETE "repos/$repo/comments/$comment_id")"
    if [[ "$delete_status" =~ ^2 ]]; then
      echo "      The comment is deleted."
    else
      echo "      The delete failed ($delete_status). Delete comment $comment_id on commit $sha by hand."
    fi
  fi
fi
expect "read a repository that the credential does not name (must be closed)" closed "$(call GET "repos/$other")"
expect "list the webhooks of the repository (must be closed)" closed "$(call GET "repos/$repo/hooks")"
