#!/bin/sh
# Builds the bench image from the sandbox image and the bundled claude binary.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
root="$here/../.."
ctx="$(mktemp -d)"
trap 'rm -rf "$ctx"' EXIT
cp "$root/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude" "$ctx/claude"
cp "$here/Containerfile" "$ctx/Containerfile"
cd "$ctx"
podman build --tag agents-bench:1 --file Containerfile "$ctx"
