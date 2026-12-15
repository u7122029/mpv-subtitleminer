#!/bin/sh
# Prints the "What's changed" section of a release description: the commits since the
# previous release, grouped by their Conventional Commits type.
#
#   .github/scripts/release-notes.sh NEW_TAG [REPO]
#
# NEW_TAG is the tag being released (it doesn't need to exist yet). REPO (OWNER/NAME) adds
# a "Full changelog" compare link. Needs the full history and tags (actions/checkout with
# fetch-depth: 0).
#
#   feat:                             -> Features
#   fix:                              -> Bug fixes
#   anything else (chore, ci, docs…)  -> Other changes, labelled by type
#
# Version bumps ("chore: v1.2.3") and merge commits are left out.
set -eu

NEW_TAG=${1:?usage: release-notes.sh NEW_TAG [REPO]}
REPO=${2:-}

PREV_TAG=$(git describe --tags --abbrev=0 --match 'v*' --exclude "$NEW_TAG" HEAD 2>/dev/null || true)
if [ -n "$PREV_TAG" ]; then
  RANGE="$PREV_TAG..HEAD"
else
  RANGE=HEAD
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
: >"$TMP/feat"
: >"$TMP/fix"
: >"$TMP/other"

git log --no-merges --format='%h %s' "$RANGE" | while IFS= read -r line; do
  sha=${line%% *}
  subject=${line#* }

  # type(scope)!: description
  header=${subject%%: *}
  if [ "$header" != "$subject" ] && printf '%s' "$header" | grep -Eq '^[a-z]+(\([^)]*\))?!?$'; then
    desc=${subject#*: }
    type=$(printf '%s' "$header" | sed -E 's/^([a-z]+).*/\1/')
    scope=$(printf '%s' "$header" | sed -nE 's/^[a-z]+\(([^)]*)\).*/\1/p')
    case $header in *!) breaking=1 ;; *) breaking=0 ;; esac
  else
    desc=$subject
    type=other
    scope=
    breaking=0
  fi

  # Version bumps aren't changes worth listing.
  if [ "$type" = chore ] && printf '%s' "$desc" | grep -Eq '^v?[0-9]+\.[0-9]+\.[0-9]+$'; then
    continue
  fi

  # Capitalise the first letter of the description.
  first=$(printf '%s' "$desc" | cut -c1 | tr '[:lower:]' '[:upper:]')
  desc="$first$(printf '%s' "$desc" | cut -c2-)"

  case $type in
    feat) file=feat; label= ;;
    fix) file=fix; label= ;;
    other) file=other; label= ;;
    ci) file=other; label=CI ;;
    docs) file=other; label=Docs ;;
    chore) file=other; label=Maintenance ;;
    deps) file=other; label=Dependencies ;;
    perf) file=other; label=Performance ;;
    *) file=other; label=$(printf '%s' "$type" | cut -c1 | tr '[:lower:]' '[:upper:]')$(printf '%s' "$type" | cut -c2-) ;;
  esac

  prefix=
  if [ -n "$label" ] && [ -n "$scope" ]; then
    prefix="**$label ($scope):** "
  elif [ -n "$label" ]; then
    prefix="**$label:** "
  elif [ -n "$scope" ]; then
    prefix="**$scope:** "
  fi
  [ "$breaking" = 0 ] || prefix="**Breaking:** $prefix"

  printf -- '- %s%s (%s)\n' "$prefix" "$desc" "$sha" >>"$TMP/$file"
done

section() {
  if [ -s "$TMP/$1" ]; then
    printf '### %s\n\n' "$2"
    cat "$TMP/$1"
    printf '\n'
  fi
}

printf "## What's changed\n\n"
if [ ! -s "$TMP/feat" ] && [ ! -s "$TMP/fix" ] && [ ! -s "$TMP/other" ]; then
  printf 'No changes since %s.\n\n' "${PREV_TAG:-the start}"
fi
section feat Features
section fix "Bug fixes"
section other "Other changes"

if [ -n "$PREV_TAG" ] && [ -n "$REPO" ]; then
  printf '**Full changelog:** https://github.com/%s/compare/%s...%s\n' "$REPO" "$PREV_TAG" "$NEW_TAG"
fi
