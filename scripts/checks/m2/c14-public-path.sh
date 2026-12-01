#!/usr/bin/env bash
# Check C14 (M2 spec, risks W1 and W5): what the public path answers from the
# internet, and how long a delivery takes to become a run.
#
# It sends five requests to the public URL of one agent:
#
#   1. No signature.                         Expected: 401
#   2. A wrong signature.                    Expected: 401
#   3. A body over 64 KiB, no signature.     Expected: 413
#   4. A signed body with a new delivery id. Expected: 202
#   5. The same request again.               Expected: 202 from the relay. The
#      host must start one run, not two.
#
# Then it asks every other path for an answer. Each must be 404: nothing but
# POST /agents/<agent> is reachable from outside.
#
# Usage:
#   HOOK_SECRET=... bash scripts/checks/m2/c14-public-path.sh https://PUBLIC-HOST/agents/AGENT
#
# It needs the owner: the public path must exist, and HOOK_SECRET must hold
# the webhook secret of the agent. The script never prints the secret. Run it
# from a network that is not the private network. After it, the owner checks
# in the UI that exactly one run started, and notes the seconds from request 4
# to the start of the run.

set -euo pipefail

url="${1:?usage: c14-public-path.sh https://PUBLIC-HOST/agents/AGENT}"
: "${HOOK_SECRET:?set HOOK_SECRET to the webhook secret of the agent}"
origin="$(printf '%s' "$url" | sed -E 's#(https?://[^/]+).*#\1#')"
delivery="check-c14-$(date +%s)"
body='{"action":"completed","check":"c14","note":"a request of check C14"}'

sign() {
  printf 'sha256=%s' "$(printf '%s' "$1" | openssl dgst -sha256 -hmac "$HOOK_SECRET" -r | cut -d' ' -f1)"
}

post() { # label, body file or string, extra curl args...
  local label="$1" data="$2"
  shift 2
  curl -sS -o /dev/null -m 20 -w "$label: %{http_code} in %{time_total}s\n" \
    -X POST "$url" -H 'content-type: application/json' \
    -H 'x-github-event: check_run' "$@" --data-binary "$data"
}

post "1 no signature" "$body" -H "x-github-delivery: $delivery-1"
post "2 wrong signature" "$body" -H "x-github-delivery: $delivery-2" \
  -H "x-hub-signature-256: sha256=$(printf '0%.0s' $(seq 1 64))"

big="$(mktemp)"
trap 'rm -f "$big"' EXIT
head -c 70000 /dev/zero | tr '\0' 'x' >"$big"
post "3 body over 64 KiB" "@$big" -H "x-github-delivery: $delivery-3"

signature="$(sign "$body")"
post "4 signed, new delivery id" "$body" -H "x-github-delivery: $delivery-4" \
  -H "x-hub-signature-256: $signature"
post "5 the same delivery again" "$body" -H "x-github-delivery: $delivery-4" \
  -H "x-hub-signature-256: $signature"

echo
echo "Paths that must not be reachable (each must be 404):"
for path in / /api/agents /api/runs /api/events /hooks /hooks/event-watcher /agents /index.html; do
  curl -sS -o /dev/null -m 20 -w "GET $path: %{http_code}\n" "$origin$path"
done
curl -sS -o /dev/null -m 20 -w "POST /api/runs: %{http_code}\n" -X POST \
  -H 'content-type: application/json' --data '{}' "$origin/api/runs"
