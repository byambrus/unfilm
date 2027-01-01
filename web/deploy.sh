#!/bin/bash
# Copyright (C) 2026 Mark Ambrus
# SPDX-License-Identifier: GPL-3.0-only
#
# Builds the page of the last commit on this computer, tests it in Chrome, and puts it on the server.
# Usage: bash web/deploy.sh <user@server>
#
# GitHub compiles and tests the tracking code. The result is kept in build/github, so only a change of that code has to wait
# for GitHub. Needs pnpm, Chrome, the GitHub command line tool, and "publish-static-site" on the server.
set -euo pipefail
cd "$(dirname "$0")"
server="${1:?Usage: bash web/deploy.sh <user@server>}"
site=https://unfilm.markambrus.com
stop() { echo "$1"; exit 1; }

# The source code of the live page is always public
git fetch -q origin main
commit="$(git rev-parse HEAD)"
if [ "$commit" != "$(git rev-parse origin/main)" ]; then stop "This is not the last commit on GitHub. Push or pull first."; fi
if [ -n "$(git status --porcelain -- . ../Sources ../tests)" ]; then stop "There are changes that are not committed."; fi

tracking=(../Sources/Core.swift ../Sources/Edges.swift ../tests/Scene.swift ../tests/main.swift core core.sh build.sh tests/Film.swift tests/build.sh ../.github/workflows/web.yml)
last="$(git log -1 --format=%H -- "${tracking[@]}")"
if [ "$(cat build/github/commit 2>/dev/null || true)" != "$last" ]; then
  run=""
  while read -r id at; do
    if git merge-base --is-ancestor "$last" "$at" 2>/dev/null; then run="$id"; break; fi
  done < <(gh run list --workflow web.yml --branch main --limit 50 --json databaseId,headSha,conclusion \
    --jq 'map(select(.conclusion == "" or .conclusion == "success")) | sort_by(.conclusion == "") | .[] | "\(.databaseId) \(.headSha)"')
  if [ -z "$run" ]; then stop "GitHub has no build of this tracking code. Start one: gh workflow run web.yml"; fi
  echo "The tracking code has changed. Waiting for GitHub to compile and test it."
  gh run watch "$run" --exit-status --interval 5 > /dev/null || stop "GitHub's build failed: gh run view $run --log-failed"
  rm -rf build/github
  gh run download "$run" --name core --dir build/github
  echo "$last" > build/github/commit
fi
cp build/github/*.wasm build/

pnpm install --frozen-lockfile --silent
pnpm --silent build > /dev/null
node tests/run.mjs

rsync -rt --delete dist/ "$server:unfilm/"
ssh "$server" 'sudo publish-static-site unfilm'

# The page, its rules for the browser, and the largest file
if [ "$(curl -fsS "$site/")" != "$(cat dist/index.html)" ]; then stop "The server sends another page."; fi
rules="$(node --no-warnings -e 'import("./vite.config.ts").then(c => console.log(c.policy))')"
core="/assets/$(basename dist/assets/core-*.wasm)"
for path in / "$core" "/assets/$(basename dist/assets/engine-*.js)" "/assets/$(basename dist/assets/helper-*.js)"; do
  if ! curl -fsS -o /dev/null -D - "$site$path" | tr -d '\r' | grep -qixF "content-security-policy: $rules"; then
    stop "$path comes without the rules in vite.config.ts."
  fi
done
curl -fsS "$site$core" | cmp - "dist$core"
echo "Live: $site, commit ${commit:0:7}"
