#!/usr/bin/env bash
# Check C16 (M2 spec, risk W6): can a read-only Cloudflare token read the log
# of a Workers Builds build?
#
# Check C12 showed that a failed "Workers Builds" check on GitHub holds a
# build id and a link to the dashboard, and no log. So a diagnosis of such a
# failure needs the log from the Cloudflare API. This check asks what the
# smallest token for that is, and how large a log is.
#
#   1. Read one build:      GET /accounts/<id>/builds/builds/<build uuid>
#   2. Read its log:        GET /accounts/<id>/builds/builds/<build uuid>/logs
#   3. A write must fail:   PATCH of a trigger that does not exist must give
#      403 (no permission), not 404 (permission, and no such trigger).
#
# Usage:
#   CF_CHECK_TOKEN=... CF_ACCOUNT_ID=... bash scripts/checks/m2/c16-cloudflare-build-log.sh BUILD_UUID
#
# It needs the owner: a token made for this check with the lowest Workers
# Builds permission that the dashboard offers (read, if it exists), the
# account id, and the uuid of one build. The uuid and the account id are in
# the link of a "Workers Builds" check on GitHub:
# dash.cloudflare.com/<account id>/workers/services/view/<worker>/production/builds/<build uuid>.
# The script never prints the token and prints no log line.
#
# The token must be a user token (My Profile > API Tokens). The Builds API
# answers "Invalid token" to an account-owned token
# (developers.cloudflare.com/workers/ci-cd/builds/api-reference/). That page
# names only "Workers Builds Configuration" at Edit. The API reference
# (developers.cloudflare.com/api/resources/workers_builds/) accepts
# "Workers CI Read" for steps 1 and 2, and only "Workers CI Write" for step 3
# (spec F26). If the token form has no read level, the check ends there: no
# read-only permission exists, and D4 drops the tool.

set -euo pipefail

build="${1:?usage: c16-cloudflare-build-log.sh BUILD_UUID}"
: "${CF_CHECK_TOKEN:?set CF_CHECK_TOKEN}"
: "${CF_ACCOUNT_ID:?set CF_ACCOUNT_ID}"
base="https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/builds"

out="$(mktemp)"
trap 'rm -f "$out"' EXIT
call() { # method, path, [data]
  curl -sS -m 30 -o "$out" -w '%{http_code}' -X "$1" "$base/$2" \
    -H "authorization: Bearer $CF_CHECK_TOKEN" \
    -H 'content-type: application/json' ${3:+--data "$3"}
}

echo "1 read the build: $(call GET "builds/$build")"
echo "  status of the build: $(jq -r '.result.status // .result.build_outcome // "not in the answer"' "$out")"
echo "2 read the log: $(call GET "builds/$build/logs")"
echo "  lines: $(jq '.result.lines | length' "$out" 2>/dev/null || echo "none")"
echo "  characters: $(jq '[.result.lines[][1] | length] | add' "$out" 2>/dev/null || echo "none")"
echo "  more pages: $(jq -r '.result.truncated // .result.cursor // "not in the answer"' "$out" 2>/dev/null)"
echo "3 a write (must be 403): $(call PATCH "triggers/00000000-0000-0000-0000-000000000000" '{"build_command":"true"}')"
