#!/usr/bin/env bash
# Decides whether tonight's scheduled build has anything to build: it does when any of the given
# paths changed since the commit the last SUCCESSFUL scheduled run of the workflow built. Measuring
# from the last success, not the last night, is what keeps a failed night from being forgotten: the
# next night still sees the change and tries again. Builds whenever it can't tell.
#
# Writes build=true|false to $GITHUB_OUTPUT.
#
# Usage: nightly-gate.sh <workflow-file> <path>...
# Needs GH_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_NAME and a checkout of HEAD.
set -euo pipefail

WORKFLOW="${1:?usage: nightly-gate.sh <workflow-file> <path>...}"
shift
[ $# -gt 0 ] || { echo "::error::nightly-gate.sh needs at least one path"; exit 1; }

decide() {
  echo "$2"
  echo "build=$1" >> "$GITHUB_OUTPUT"
  exit 0
}

[ "${GITHUB_EVENT_NAME:-}" = "schedule" ] || decide true "Not a scheduled run: building."

LAST="$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/$WORKFLOW/runs?event=schedule&status=success&per_page=1" \
  --jq '.workflow_runs[0].head_sha // empty')"
[ -n "$LAST" ] || decide true "No earlier successful nightly: building."

[ "$LAST" != "$(git rev-parse HEAD)" ] || decide false "Nothing has landed since the last nightly (${LAST:0:7}): skipping."

git fetch -q --depth=1 origin "$LAST" 2>/dev/null \
  || decide true "Couldn't fetch the last nightly's commit ${LAST:0:7}: building."

if git diff --quiet "$LAST" HEAD -- "$@" ':(exclude,glob)**/*.md'; then
  decide false "Nothing the app is built from changed since ${LAST:0:7}: skipping."
fi
decide true "Changes since ${LAST:0:7}: building."
