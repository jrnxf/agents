#!/usr/bin/env bash
# Check C17 (M2 spec, risks W2, W3, W16): what GitHub records for the
# deliveries of the real webhook.
#
#   1. The deliveries with the status that GitHub shows for each. After the
#      public path exists, every one must be "OK": the relay answers 202 to
#      each signed event, also to one that the agent ignores.
#   2. Which events arrived, by name and action. This is the real ratio of
#      events to runs, and it tests the event choice of the spec (W3: does
#      the App get the check_suite events of Cloudflare?). This part works
#      also before the public path exists: GitHub records a delivery that
#      it could not send, with its event, action and body. The script reads
#      the body of the newest 30 check_suite deliveries and counts them by
#      the app that ran the checks.
#   3. Every delivery on its own line, with the numeric id that --redeliver
#      takes. The guid on the same line is the X-GitHub-Delivery id, which a
#      run keeps. --redeliver does not take the guid.
#   4. With --redeliver ID: ask GitHub to send one delivery again. The docs
#      say that the redelivery has the same X-GitHub-Delivery id. The owner
#      then checks in the UI that no second run started.
#
# Usage:
#   The App webhook (spec 5.4, D3). It needs the App id and the key file
#   of github-app-token.sh. The endpoints of an App webhook take only an app
#   token (docs.github.com/en/rest/apps/webhooks):
#     GITHUB_APP_ID=... GITHUB_APP_KEY_FILE=path/to/key.pem \
#       bash scripts/checks/m2/c17-github-deliveries.sh app [--redeliver DELIVERY_ID]
#
#   A repository webhook, the fallback of spec 5.4. It needs `gh` logged in
#   as an admin of the repository:
#     bash scripts/checks/m2/c17-github-deliveries.sh repo OWNER/REPO HOOK_ID [--redeliver DELIVERY_ID]
#
# Step 4 makes GitHub send one request to the public path, so it runs only
# when the owner asks for it. The script prints no credential and no body.

set -euo pipefail

# The id of a delivery is a 64-bit integer. A jq before 1.7 can round a large
# one, and then the printed id names no delivery.
if [ "$(printf '{"id":9007199254740993}' | jq -r .id)" != 9007199254740993 ]; then
  echo "this jq rounds a large number. Use jq 1.7 or later." >&2
  exit 1
fi

here="$(cd "$(dirname "$0")" && pwd)"
mode="${1:?usage: c17-github-deliveries.sh app | repo OWNER/REPO HOOK_ID, then [--redeliver ID]}"
shift

case "$mode" in
  app)
    jwt="$(bash "$here/github-app-token.sh" jwt)"
    app_get() { # path; follows the Link header of GitHub to the last page
      local url="https://api.github.com/$1" headers page
      headers="$(mktemp)"
      while [ -n "$url" ]; do
        page="$(curl -sS -m 30 -D "$headers" "$url" \
          -H "authorization: Bearer $jwt" \
          -H 'accept: application/vnd.github+json' \
          -H 'x-github-api-version: 2022-11-28')"
        printf '%s\n' "$page"
        url="$(grep -i '^link:' "$headers" | tr ',' '\n' | grep 'rel="next"' | sed -E 's/.*<([^>]+)>.*/\1/' || true)"
      done
      rm -f "$headers"
    }
    if [ "${1:-}" = "--redeliver" ]; then
      id="${2:?give the delivery id}"
      code="$(curl -sS -m 30 -o /dev/null -w '%{http_code}' -X POST "https://api.github.com/app/hook/deliveries/$id/attempts" \
        -H "authorization: Bearer $jwt" \
        -H 'accept: application/vnd.github+json' \
        -H 'x-github-api-version: 2022-11-28')"
      if [ "$code" != 202 ]; then
        echo "GitHub did not accept the redelivery of $id: HTTP $code" >&2
        exit 1
      fi
      echo "asked GitHub to send delivery $id again"
      sleep 5
    fi
    deliveries="$(app_get "app/hook/deliveries?per_page=100" | jq -s 'add')"
    one() { app_get "app/hook/deliveries/$1"; }
    ;;
  repo)
    repo="${1:?give OWNER/REPO}"
    hook="${2:?give the id of the webhook}"
    if [ "${3:-}" = "--redeliver" ]; then
      id="${4:?give the delivery id}"
      gh api -X POST "repos/$repo/hooks/$hook/deliveries/$id/attempts" >/dev/null
      echo "asked GitHub to send delivery $id again"
      sleep 5
    fi
    deliveries="$(gh api --paginate "repos/$repo/hooks/$hook/deliveries?per_page=100" | jq -s 'add')"
    one() { gh api "repos/$repo/hooks/$hook/deliveries/$1"; }
    ;;
  *)
    echo "the mode is app or repo" >&2
    exit 2
    ;;
esac

if ! jq -e 'type == "array"' <<<"$deliveries" >/dev/null; then
  echo "GitHub gave no list: $(jq -r '.message? // "no message"' <<<"$deliveries")" >&2
  exit 1
fi
echo "deliveries: $(jq length <<<"$deliveries"), from $(jq -r 'map(.delivered_at) | min // "-"' <<<"$deliveries") to $(jq -r 'map(.delivered_at) | max // "-"' <<<"$deliveries")"
echo "== deliveries by status"
jq -r 'group_by(.status)[] | "  \(.[0].status) (code \(.[0].status_code)): \(length)"' <<<"$deliveries"
echo "== deliveries by event and action"
jq -r 'group_by(.event + " " + (.action // "-"))[] | "  \(.[0].event) \(.[0].action // "-"): \(length)"' <<<"$deliveries"
echo "== deliveries by repository id and event"
jq -r 'group_by((.repository_id | tostring) + " " + .event)[] | "  \(.[0].repository_id) \(.[0].event): \(length)"' <<<"$deliveries"
echo "== the app behind each check_suite delivery, newest 30 (W3: is Cloudflare in it?)"
echo "   count, app, action, conclusion, repository, branch, commit"
for id in $(jq -r '[.[] | select(.event == "check_suite")] | sort_by(.delivered_at) | reverse | .[:30][] | .id' <<<"$deliveries"); do
  one "$id" | jq -r '.request.payload // {} |
    "\(.check_suite.app.slug // "-") \(.action // "-") \(.check_suite.conclusion // "-") \(.repository.full_name // "-") \(.check_suite.head_branch // "-") \((.check_suite.head_sha // "-")[:7])"'
done | sort | uniq -c | sed 's/^/  /'
echo "== deliveries that GitHub sent more than once (same guid)"
jq -r 'group_by(.guid)[] | select(length > 1) | "  \(.[0].guid): \(length) attempts, redelivery \(map(.redelivery) | any)"' <<<"$deliveries"
echo "== slowest answers (GitHub gives up after 10 seconds)"
jq -r 'sort_by(-.duration)[:3][] | "  \(.duration)s \(.event) \(.status)"' <<<"$deliveries"
echo "== every delivery, newest first (--redeliver takes the id)"
echo "   id, time, event, action, status, code, guid, redelivery"
jq -r 'sort_by(.delivered_at) | reverse | .[] |
  "  id \(.id)  \(.delivered_at)  \(.event) \(.action // "-")  \(.status) (code \(.status_code))  guid \(.guid)  redelivery \(.redelivery)"' <<<"$deliveries"
