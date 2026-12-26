#!/usr/bin/env bash
# The API image's upload stage can talk to Sentry (#469): builds `maps` without a
# DSN, so nothing is uploaded, then asks the real sentry.io with a made-up token.
# Sentry refusing the token means the TLS handshake worked. The unit tests cannot
# show this: their stand-in for Sentry speaks plain HTTP.
#
#   bash apps/api/scripts/check-image-tls.sh        (from anywhere; needs Docker and the network)
set -euo pipefail
cd "$(dirname "$0")/../../.."

image=ansari-api-maps-check
docker build -f apps/api/Dockerfile --target maps -t "$image" .
trap 'docker image rm "$image" >/dev/null' EXIT

output=$(docker run --rm -w /repo/apps/api -e SENTRY_URL=https://sentry.io/ -e SENTRY_AUTH_TOKEN=made-up-token \
  "$image" node_modules/.bin/sentry-cli organizations list 2>&1) && status=0 || status=$?

if [ "$status" -ne 0 ] && grep -q 'http status: 401' <<<"$output"; then
  echo 'check-image-tls: ok, sentry.io answered and refused the made-up token'
else
  echo "check-image-tls: expected a 401 from sentry.io, got exit $status:" >&2
  echo "$output" >&2
  exit 1
fi
