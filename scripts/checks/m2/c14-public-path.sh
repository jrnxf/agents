#!/usr/bin/env bash
# Check C14 (M2 spec, risks W1 and W5): what the public host name answers from
# the internet.
#
# Part 1 sends five requests to the public URL of the event watcher:
#
#   1. No signature.                         Expected: 401
#   2. A wrong signature.                    Expected: 401
#   3. A body over 64 KiB, no signature.     Expected: 413
#   4. A signed body with a new delivery id. Expected: 202
#   5. The same request again.               Expected: 202
#
# Part 2 sends requests that the Worker route `/agents/*` covers and that are
# not `POST /agents/<agent id>`. The relay must answer each with 404. Parts 1
# and 2 are criterion 50 on the real relay.
#
# Part 3 asks for paths of the UI and the API. The route does not cover them, so
# the relay never sees them. Cloudflare sends each to the address of the DNS
# record, which must be no server. The expected answer is 404, 521, 522 or 523.
# The last three are Cloudflare errors for an origin that it cannot reach. Each
# of these requests can take about 20s. Any other answer is a failure, because
# something answered or the setup is not the one of docs/host.md. This is only a
# part of criterion 51: the script asks one host name and scans no port.
#
# The script proves no part of criterion 52. Requests 4 and 5 are `check_run`
# events, which the event watcher ignores, so they start no run. The script also
# cannot read the service. "The public path check" in docs/release.md, step 4,
# checks all of criterion 52 by hand: a run starts, only one run starts, and it
# starts 30s or less after the delivery.
#
# Usage:
#   HOOK_SECRET=... bash scripts/checks/m2/c14-public-path.sh https://PUBLIC-HOST/agents/event-watcher
#
# It needs the owner: the public path must exist, and HOOK_SECRET must hold
# the webhook secret of the agent. The script never prints the secret. Run it
# from a network that is not the private network. It exits with 1 when an answer
# is not the expected one.

set -euo pipefail

usage="usage: c14-public-path.sh https://PUBLIC-HOST/agents/AGENT"
url="${1:?$usage}"
: "${HOOK_SECRET:?set HOOK_SECRET to the webhook secret of the agent}"
if [[ ! "$url" =~ ^(https?://[^/]+)/agents/([a-z0-9-]+)$ ]]; then
  echo "$usage" >&2
  exit 2
fi
origin="${BASH_REMATCH[1]}"
agent="${BASH_REMATCH[2]}"
delivery="check-c14-$(date +%s)"
body='{"action":"completed","check":"c14","note":"a request of check C14"}'
failures=0

sign() {
  printf 'sha256=%s' "$(printf '%s' "$1" | openssl dgst -sha256 -hmac "$HOOK_SECRET" -r | cut -d' ' -f1)"
}

request() { # label, expected statuses with a space between them, curl args...
  local label="$1" expected="$2" answer code verdict=ok
  shift 2
  # A request with no answer gives the status 000, which is a failure too.
  answer="$(curl -sS -o /dev/null -m 40 -w '%{http_code} %{time_total}' "$@")" || true
  code="${answer%% *}"
  if [[ " $expected " != *" $code "* ]]; then
    verdict=FAIL
    failures=$((failures + 1))
  fi
  printf '%-4s %s: %s in %ss (expected %s)\n' \
    "$verdict" "$label" "$code" "${answer##* }" "${expected// / or }"
}

post() { # label, expected status, body file or string, extra curl args...
  local label="$1" expected="$2" data="$3"
  shift 3
  request "$label" "$expected" \
    -X POST "$url" -H 'content-type: application/json' \
    -H 'x-github-event: check_run' "$@" --data-binary "$data"
}

echo "The five requests to the relay:"
post "1 no signature" 401 "$body" -H "x-github-delivery: $delivery-1"
post "2 wrong signature" 401 "$body" -H "x-github-delivery: $delivery-2" \
  -H "x-hub-signature-256: sha256=$(printf '0%.0s' $(seq 1 64))"

big="$(mktemp)"
trap 'rm -f "$big"' EXIT
head -c 70000 /dev/zero | tr '\0' 'x' >"$big"
post "3 body over 64 KiB" 413 "@$big" -H "x-github-delivery: $delivery-3"

signature="$(sign "$body")"
post "4 signed, new delivery id" 202 "$body" -H "x-github-delivery: $delivery-4" \
  -H "x-hub-signature-256: $signature"
post "5 the same delivery again" 202 "$body" -H "x-github-delivery: $delivery-4" \
  -H "x-hub-signature-256: $signature"

echo
echo "Other requests on the route of the relay:"
request "GET /agents/" 404 "$origin/agents/"
request "GET /agents/$agent" 404 "$url"
request "POST /agents/" 404 --data '' "$origin/agents/"
request "POST /agents/$agent/runs" 404 --data '' "$url/runs"

echo
echo "Paths outside the route, where the service must not answer:"
outside="404 521 522 523"
for path in / /api/agents /api/runs /api/events /hooks "/hooks/$agent" /agents /index.html; do
  request "GET $path" "$outside" "$origin$path"
done
for path in /api/runs "/hooks/$agent"; do
  request "POST $path" "$outside" -X POST \
    -H 'content-type: application/json' --data '{}' "$origin$path"
done

echo
if ((failures > 0)); then
  echo "$failures request(s) gave an answer that was not expected."
else
  echo "All answers are the expected ones."
fi
echo "Criterion 52 is not checked here. Do step 4 of \"The public path check\" in docs/release.md."
((failures == 0))
