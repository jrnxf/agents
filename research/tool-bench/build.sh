#!/bin/sh
# Builds the bench image from the sandbox image and the bundled claude binary.
# Usage: build.sh [tag], default agents-bench:2.
set -eu
tag="${1:-agents-bench:2}"
here="$(cd "$(dirname "$0")" && pwd)"
root="$here/../.."
ctx="$(mktemp -d)"
trap 'rm -rf "$ctx"' EXIT
cp "$root/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude" "$ctx/claude"
cp "$here/Containerfile" "$ctx/Containerfile"
cd "$ctx"
podman build --network=host --tag "$tag" --file Containerfile "$ctx"
