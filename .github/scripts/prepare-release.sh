#!/usr/bin/env bash
# Names the next release: raises the version in the root package.json, the one place it is written
# (docs/RELEASES.md → Numbers), and gives it a section in CHANGELOG.md listing what has landed
# since the last release, to be edited into words for people before it is committed.
#
#   bash .github/scripts/prepare-release.sh minor && git diff
#
# It makes no tag: the release workflow does, last, once everything it promises is built.
#
# Usage: prepare-release.sh <patch|minor|major>
#   In Actions, writes `version` to $GITHUB_OUTPUT.
set -euo pipefail

BUMP="${1:?usage: prepare-release.sh <patch|minor|major>}"
CHANGELOG="CHANGELOG.md"

CURRENT="$(node -p "require('./package.json').version")"
if ! [[ "$CURRENT" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::package.json names version '$CURRENT', which isn't X.Y.Z." >&2
  exit 1
fi

IFS=. read -r MAJOR MINOR PATCH <<<"$CURRENT"
case "$BUMP" in
  major) MAJOR=$((MAJOR + 1)); MINOR=0; PATCH=0 ;;
  minor) MINOR=$((MINOR + 1)); PATCH=0 ;;
  patch) PATCH=$((PATCH + 1)) ;;
  *) echo "::error::unknown bump '$BUMP': patch, minor or major" >&2; exit 1 ;;
esac
NEXT="${MAJOR}.${MINOR}.${PATCH}"

if git rev-parse -q --verify "refs/tags/v${NEXT}" >/dev/null; then
  echo "::error::v${NEXT} is already released." >&2
  exit 1
fi

# Only the first "version" in the file, which is the package's own; the rest of it stays as written.
sed -i -E "0,/\"version\": \"[^\"]+\"/s//\"version\": \"${NEXT}\"/" package.json

PREVIOUS="$(git tag -l 'v*' --sort=-v:refname | head -n1)"
RANGE="HEAD"
[ -n "$PREVIOUS" ] && RANGE="${PREVIOUS}..HEAD"
ENTRIES="$(git log --no-merges --invert-grep --grep='^Release [0-9]' --format='- %s' "$RANGE")"
[ -n "$ENTRIES" ] || ENTRIES="- Nothing recorded."

section="$(mktemp)"
{
  printf '## %s — %s\n\n' "$NEXT" "$(date -u +%Y-%m-%d)"
  printf '%s\n\n' "$ENTRIES"
} > "$section"

# In above the newest section, so the file stays newest first.
awk -v section="$section" '
  !done && /^## / { while ((getline line < section) > 0) print line; done = 1 }
  { print }
  END { if (!done) { while ((getline line < section) > 0) print line } }
' "$CHANGELOG" > "$section.out"
mv "$section.out" "$CHANGELOG"
rm -f "$section"

echo "${CURRENT} -> ${NEXT}, with what has landed since ${PREVIOUS:-the beginning}."
if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "version=${NEXT}" >> "$GITHUB_OUTPUT"; fi
