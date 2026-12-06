#!/usr/bin/env bash
# Prints the version a build carries (docs/RELEASES.md → Numbers), and nothing else.
#
#   a release      the number the root package.json names, bare: 0.2.0. The release workflow gives
#                  it as $VERSION_INPUT, and it is printed as given.
#   anything else  <base>.<N>: that base, and how many commits this one is past the commit that set
#                  it, counting that one: 0.2.0.1, 0.2.0.2, … A new base starts over at .1 and still
#                  sorts above every build of the last, since SideStore and people alike compare the
#                  parts most significant first.
#
# Usage: build-version.sh    (from the repository's root, with its whole history)
set -euo pipefail

if [ -n "${VERSION_INPUT:-}" ]; then
  echo "$VERSION_INPUT"
  exit 0
fi

# Counting on a shallow clone would name every build <base>.1.
if [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
  echo "::error::build-version.sh needs the whole history: set fetch-depth: 0 on the checkout." >&2
  exit 1
fi

version_at() {
  git show "$1:package.json" 2>/dev/null | node -pe "JSON.parse(require('fs').readFileSync(0, 'utf8')).version ?? ''" 2>/dev/null || true
}

BASE="$(node -p "require('./package.json').version")"

# The commit that set this base: the newest along the first parents whose package.json names it
# while its parent's doesn't. First parents, so a branch that merged main in counts from main's
# commit and not from its own merge.
BUMP=""
while read -r sha; do
  [ -n "$sha" ] || continue
  [ "$(version_at "$sha")" = "$BASE" ] || continue
  [ "$(version_at "${sha}^")" = "$BASE" ] && continue
  BUMP="$sha"
  break
done < <(git log --first-parent --format=%H -- package.json)

if [ -n "$BUMP" ]; then
  COUNT="$(git rev-list --count "${BUMP}..HEAD")"
else
  COUNT="$(git rev-list --count HEAD)"
  echo "::warning::No commit sets version ${BASE}: counting every commit." >&2
fi

echo "${BASE}.$((COUNT + 1))"
