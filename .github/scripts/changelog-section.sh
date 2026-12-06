#!/usr/bin/env bash
# Prints what CHANGELOG.md says of one release: the lines under its `## X.Y.Z — DATE` heading,
# without the heading or the blank lines around them. Nothing, for a version with no section.
#
# Usage: changelog-section.sh <version> [changelog]
set -euo pipefail

VERSION="${1:?usage: changelog-section.sh <version> [changelog]}"
CHANGELOG="${2:-CHANGELOG.md}"

[ -f "$CHANGELOG" ] || exit 0

# The heading is matched by its version field: `## 0.2.1` is not found by a search for 0.2. Blank
# lines are held back until another line follows, which keeps the ones between paragraphs only.
awk -v want="$VERSION" '
  /^## / { inside = ($2 == want); next }
  !inside { next }
  /^$/ { if (seen) pending++; next }
  { while (pending-- > 0) print ""; pending = 0; seen = 1; print }
' "$CHANGELOG"
