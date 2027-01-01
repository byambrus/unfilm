#!/bin/bash
# Copyright (C) 2026 Mark Ambrus
# SPDX-License-Identifier: GPL-3.0-only
#
# Puts the page that GitHub built and tested for the last commit on the server.
# Usage: bash web/deploy.sh <user@server>
#
# Needs the GitHub command line tool, and "publish-static-site" on the server.
set -euo pipefail
cd "$(dirname "$0")"
server="${1:?Usage: bash web/deploy.sh <user@server>}"
site=https://unfilm.markambrus.com

git fetch -q origin main
commit="$(git rev-parse origin/main)"
run="$(gh run list --workflow build.yml --branch main --commit "$commit" --status success --limit 1 --json databaseId --jq '.[0].databaseId // empty')"
if [ -z "$run" ]; then echo "GitHub has no finished, successful build of $commit."; exit 1; fi

files="$(mktemp -d)"
trap 'rm -rf "$files"' EXIT
gh run download "$run" --name web --dir "$files"
test -s "$files/index.html"
rsync -rt --delete --chmod=D755,F644 "$files/" "$server:unfilm/"
ssh "$server" 'sudo publish-static-site unfilm'

# The page, its rules for the browser, and the largest file
live="$(curl -fsS "$site/")"
if [ "$live" != "$(cat "$files/index.html")" ]; then echo "The server sends another page."; exit 1; fi
rules="$(node --no-warnings -e 'import("./vite.config.ts").then(c => console.log(c.policy))')"
core="/assets/$(basename "$files"/assets/core-*.wasm)"
for path in / "$core" "/assets/$(basename "$files"/assets/engine-*.js)" "/assets/$(basename "$files"/assets/helper-*.js)"; do
  if ! curl -fsS -o /dev/null -D - "$site$path" | tr -d '\r' | grep -qixF "content-security-policy: $rules"; then
    echo "$path comes without the rules in vite.config.ts."; exit 1
  fi
done
curl -fsS "$site$core" | cmp - "$files$core"
echo "Live: $site, commit ${commit:0:7}"
