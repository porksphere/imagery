#!/usr/bin/env bash
# Prints what a rolling channel (ios-nightly, ios-app, …) picked up since it last published: the
# subject of each commit since the one its last build was made from. A release quotes CHANGELOG.md
# instead (changelog-section.sh).
#
# The last build's commit is a `built-sha: <40 hex>` marker in the body of the channel's GitHub
# release, which `stamp-line` prints for the publisher to put there. A channel that has never
# published, or whose last build is no ancestor of this one (another branch, a rebase), lists its
# newest commits rather than a range it can't work out.
#
# Usage: rolling-notes.sh <channel>
#        rolling-notes.sh stamp-line <sha>
# Needs gh, GITHUB_REPOSITORY and a checkout with history.
set -euo pipefail

FALLBACK_COMMITS=15

if [ "${1:-}" = "stamp-line" ]; then
  printf '<!-- built-sha: %s -->\n' "${2:?usage: rolling-notes.sh stamp-line <sha>}"
  exit 0
fi

CHANNEL="${1:?usage: rolling-notes.sh <channel>}"
REPO="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY not set}"
HEAD_SHA="$(git rev-parse HEAD)"

LAST="$(gh release view "$CHANNEL" --repo "$REPO" --json body -q .body 2>/dev/null \
  | sed -n 's/.*built-sha: \([0-9a-f]\{40\}\).*/\1/p' | head -n1 || true)"

if [ -n "$LAST" ] && [ "$LAST" != "$HEAD_SHA" ] && git merge-base --is-ancestor "$LAST" HEAD 2>/dev/null; then
  git log "${LAST}..HEAD" --no-merges --pretty=format:'• %s'
else
  git log -n "$FALLBACK_COMMITS" --no-merges --pretty=format:'• %s' HEAD
fi
