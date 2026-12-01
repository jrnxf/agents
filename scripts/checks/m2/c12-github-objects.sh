#!/usr/bin/env bash
# Check C12 (M2 spec, risks W3 and W6): what GitHub holds about a check, read
# from a real repository.
#
#   1. How many check runs does one commit get, from which apps? Each one is
#      one `check_run` webhook event at its end, and one more at its start.
#   2. How large is a webhook body? The body of a `check_run` or a
#      `workflow_run` event embeds the API object, the repository and the
#      sender, so the sum of those three is a close lower bound.
#   3. What does a check of an app other than GitHub Actions hold: the length
#      of its output title, summary and text, and the host of its details URL.
#      This says if the log of such a check is on GitHub or elsewhere.
#   4. For the newest failed job of GitHub Actions: the size of its log.
#
# Usage: bash scripts/checks/m2/c12-github-objects.sh OWNER/REPO [COMMITS]
# It needs `gh` with a login that can read the repository, and `jq`. It only
# reads. It prints numbers, app names and URL hosts, and no log text.

set -euo pipefail

repo="${1:?usage: c12-github-objects.sh OWNER/REPO [COMMITS]}"
commits="${2:-30}"

size() { wc -c | tr -d ' '; }

echo "== 1. Check runs for each of the last $commits commits of the default branch"
shas="$(gh api "repos/$repo/commits?per_page=$commits" --jq '.[].sha')"
all="$(mktemp)"
trap 'rm -f "$all"' EXIT
max=0
for sha in $shas; do
  runs="$(gh api "repos/$repo/commits/$sha/check-runs?per_page=100" --jq '.check_runs')"
  n="$(jq 'length' <<<"$runs")"
  [ "$n" -gt "$max" ] && max="$n"
  jq -c '.[]' <<<"$runs" >>"$all"
done
echo "most check runs on one commit: $max"
echo "check runs by app and conclusion:"
jq -s -r 'group_by(.app.slug + " " + (.conclusion // "none"))[]
  | "  \(.[0].app.slug) \(.[0].conclusion // "none"): \(length)"' "$all"

echo
echo "== 1b. Check suites of the newest commit (one \`check_suite\` event for each at its end)"
head_sha="$(head -n 1 <<<"$shas")"
suites="$(gh api "repos/$repo/commits/$head_sha/check-suites?per_page=100" --jq '.check_suites')"
echo "check runs on that commit: $(gh api "repos/$repo/commits/$head_sha/check-runs?per_page=100" --jq '.total_count')"
jq -r '.[] | "  \(.app.slug) \(.status) \(.conclusion // "none"): \(.latest_check_runs_count) check runs"' <<<"$suites"
echo "largest check suite object: $(jq 'map(tojson | length) | max // 0' <<<"$suites") bytes"

echo
echo "== 2. Size of a webhook body (lower bound, bytes)"
repo_bytes="$(gh api "repos/$repo" | size)"
sender_bytes="$(gh api user | size)"
largest_check="$(jq -s 'map(tojson | length) | max // 0' "$all")"
echo "repository object: $repo_bytes, sender object: $sender_bytes"
echo "largest check run object: $largest_check"
echo "check_run body, about: $((repo_bytes + sender_bytes + largest_check))"
run_id="$(gh api "repos/$repo/actions/runs?per_page=1" --jq '.workflow_runs[0].id // empty')"
if [ -n "$run_id" ]; then
  run_bytes="$(gh api "repos/$repo/actions/runs/$run_id" | size)"
  echo "workflow run object: $run_bytes"
  echo "workflow_run body, about: $((repo_bytes + sender_bytes + run_bytes))"
else
  echo "no workflow run in this repository"
fi

echo
echo "== 3. Checks of apps other than GitHub Actions"
jq -s -r 'map(select(.app.slug != "github-actions"))
  | group_by(.app.slug + " " + (.conclusion // "none"))[]
  | (max_by((.output.text // "") | length)) as $c
  | "  \($c.app.slug) \($c.conclusion // "none") (\(length) runs): title \(($c.output.title // "") | length) chars, summary \(($c.output.summary // "") | length) chars, text \(($c.output.text // "") | length) chars, annotations \($c.output.annotations_count), details host \(($c.details_url // "") | capture("^https?://(?<h>[^/]+)").h // "none")"' "$all"

echo
echo "== 4. The newest failed job of GitHub Actions"
failed_run="$(gh api "repos/$repo/actions/runs?status=failure&per_page=1" --jq '.workflow_runs[0].id // empty')"
if [ -z "$failed_run" ]; then
  echo "no failed workflow run"
  exit 0
fi
job="$(gh api "repos/$repo/actions/runs/$failed_run/jobs" --jq '[.jobs[] | select(.conclusion == "failure")][0]')"
job_id="$(jq -r '.id // empty' <<<"$job")"
if [ -z "$job_id" ]; then
  echo "the failed run has no failed job"
  exit 0
fi
echo "steps of the job: $(jq '.steps | length' <<<"$job"), failed steps: $(jq '[.steps[] | select(.conclusion == "failure")] | length' <<<"$job")"
log="$(mktemp)"
if gh api "repos/$repo/actions/jobs/$job_id/logs" >"$log" 2>/dev/null; then
  echo "log: $(size <"$log") bytes, $(wc -l <"$log" | tr -d ' ') lines"
else
  echo "the log is not there (GitHub removes a log after the retention time)"
fi
rm -f "$log"
