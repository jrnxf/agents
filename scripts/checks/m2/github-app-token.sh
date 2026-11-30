#!/usr/bin/env bash
# The credential of the GitHub App of M2 (spec 5.4), for the checks C15 and
# C17. It signs an app token (a JWT, RS256) with the private key of the App,
# and can trade it for an installation token for one repository.
#
#   jwt                The app token. It lives 9 minutes. C17 reads the
#                      deliveries of the App webhook with it.
#   install OWNER/REPO An installation token for that one repository. It
#                      lives one hour. C15 measures what it can read.
#
# Usage, always inside a $(...) so that the credential goes straight to the
# check and is never shown:
#   GITHUB_APP_ID=... GITHUB_APP_KEY_FILE=path/to/key.pem \
#     bash scripts/checks/m2/github-app-token.sh install OWNER/REPO
#
# The docs: the app token is RS256, iat 60 seconds in the past, exp 10 minutes
# or less, iss the App id
# (docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app).
# The installation endpoints are in docs.github.com/en/rest/apps/apps.

set -euo pipefail

: "${GITHUB_APP_ID:?set GITHUB_APP_ID}"
: "${GITHUB_APP_KEY_FILE:?set GITHUB_APP_KEY_FILE to the path of the .pem file}"
[ -r "$GITHUB_APP_KEY_FILE" ] || { echo "cannot read $GITHUB_APP_KEY_FILE" >&2; exit 1; }

b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
now="$(date +%s)"
header="$(printf '{"alg":"RS256","typ":"JWT"}' | b64url)"
payload="$(printf '{"iat":%d,"exp":%d,"iss":"%s"}' $((now - 60)) $((now + 540)) "$GITHUB_APP_ID" | b64url)"
signature="$(printf '%s.%s' "$header" "$payload" |
  openssl dgst -sha256 -sign "$GITHUB_APP_KEY_FILE" -binary | b64url)"
jwt="$header.$payload.$signature"

github() { # method, path, [data]
  curl -sS -m 30 -X "$1" "https://api.github.com/$2" \
    -H "authorization: Bearer $jwt" \
    -H 'accept: application/vnd.github+json' \
    -H 'x-github-api-version: 2022-11-28' \
    ${3:+--data "$3"}
}

case "${1:-}" in
  jwt)
    printf '%s\n' "$jwt"
    ;;
  install)
    repo="${2:?usage: github-app-token.sh install OWNER/REPO}"
    installation="$(github GET "repos/$repo/installation")"
    id="$(jq -r '.id // empty' <<<"$installation")"
    if [ -z "$id" ]; then
      echo "The App has no installation on $repo: $(jq -r '.message // "no message"' <<<"$installation")" >&2
      exit 1
    fi
    answer="$(github POST "app/installations/$id/access_tokens" "{\"repositories\":[\"${repo#*/}\"]}")"
    token="$(jq -r '.token // empty' <<<"$answer")"
    if [ -z "$token" ]; then
      echo "GitHub gave no installation token: $(jq -r '.message // "no message"' <<<"$answer")" >&2
      exit 1
    fi
    printf '%s\n' "$token"
    ;;
  *)
    echo "usage: github-app-token.sh jwt | install OWNER/REPO" >&2
    exit 2
    ;;
esac
