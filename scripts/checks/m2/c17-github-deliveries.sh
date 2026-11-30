#!/usr/bin/env bash
# Check C17 (M2 spec, risk W2): what GitHub records for the deliveries of the
# real webhook, after the public path exists.
#
#   1. The deliveries of the last 3 days with the status that GitHub shows
#      for each. Every one must be "OK": the relay answers 202 to each signed
#      event, also to one that the agent ignores.
#   2. Which events arrived, by name and action. This is the real ratio of
#      events to runs, and it tests the event choice of the spec.
#   3. With --redeliver ID: ask GitHub to send one delivery again. The docs
#      say that the redelivery has the same X-GitHub-Delivery id. The owner
#      then checks in the UI that no second run started.
#
# Usage:
#   bash scripts/checks/m2/c17-github-deliveries.sh OWNER/REPO HOOK_ID [--redeliver DELIVERY_ID]
#
# It needs the owner: the webhook must exist, and `gh` must be logged in as an
# admin of the repository (the deliveries of a repository webhook need the
# Webhooks permission). Step 3 makes GitHub send one request to the public
# path, so it runs only when the owner asks for it.

set -euo pipefail

repo="${1:?usage: c17-github-deliveries.sh OWNER/REPO HOOK_ID [--redeliver DELIVERY_ID]}"
hook="${2:?give the id of the webhook}"

if [ "${3:-}" = "--redeliver" ]; then
  id="${4:?give the delivery id}"
  gh api -X POST "repos/$repo/hooks/$hook/deliveries/$id/attempts" >/dev/null
  echo "asked GitHub to send delivery $id again"
  sleep 5
fi

deliveries="$(gh api --paginate "repos/$repo/hooks/$hook/deliveries?per_page=100")"
echo "== deliveries by status"
jq -r 'group_by(.status)[] | "  \(.[0].status) (code \(.[0].status_code)): \(length)"' <<<"$deliveries"
echo "== deliveries by event and action"
jq -r 'group_by(.event + " " + (.action // "-"))[] | "  \(.[0].event) \(.[0].action // "-"): \(length)"' <<<"$deliveries"
echo "== deliveries that GitHub sent more than once (same guid)"
jq -r 'group_by(.guid)[] | select(length > 1) | "  \(.[0].guid): \(length) attempts, redelivery \(map(.redelivery) | any)"' <<<"$deliveries"
echo "== slowest answers (GitHub gives up after 10 seconds)"
jq -r 'sort_by(-.duration)[:3][] | "  \(.duration)s \(.event) \(.status)"' <<<"$deliveries"
