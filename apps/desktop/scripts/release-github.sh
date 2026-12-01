#!/bin/bash
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }

publish=0
case ${1:-} in
  --publish) publish=1 ;;
  --dry-run|"") ;;
  *) fail "Usage: $0 [--dry-run|--publish]" ;;
esac
[ "$#" -le 1 ] || fail "Usage: $0 [--dry-run|--publish]"
[ "$(uname -m)" = arm64 ] && [ "$(uname -s)" = Darwin ] || fail "An Apple silicon Mac is required."

repo=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
cd "$repo"
commit=$(git rev-parse HEAD)
short=$(git rev-parse --short "$commit")
version=$(git show "$commit:apps/desktop/mygo.json" | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).version')
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "Invalid desktop version."
tag="v$version"

check_tag() {
  if git show-ref --verify --quiet "refs/tags/$tag"; then
    fail "Local tag $tag already exists."
  fi
  local status
  if git ls-remote --exit-code --refs origin "refs/tags/$tag" >/dev/null; then
    fail "Tag $tag already exists on origin."
  else
    status=$?
    [ "$status" = 2 ] || fail "Could not verify tags on origin (git exit $status)."
  fi
}

check_tag
if [ "$publish" = 1 ]; then
  [ "${HEYA_DIST_SIGN-}" != - ] && [ "${HEYA_NOTARIZE:-1}" = 1 ] ||
    fail "A draft upload requires Developer ID signing and notarization."
  command -v gh >/dev/null || fail "Install and authenticate GitHub CLI."
  remote=$(git remote get-url origin)
  case "$remote" in
    https://github.com/*) github_repo=${remote#https://github.com/} ;;
    git@github.com:*) github_repo=${remote#git@github.com:} ;;
    ssh://git@github.com/*) github_repo=${remote#ssh://git@github.com/} ;;
    *) fail "Origin must point to a GitHub repository." ;;
  esac
  github_repo=${github_repo%.git}
  [[ "$github_repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail "Invalid GitHub origin."
  [ "${GH_REPO:-$github_repo}" = "$github_repo" ] || fail "GH_REPO does not match origin."
fi

out=${HEYA_DIST_OUT:-${HEYA_BUILD_CACHE:-$HOME/Library/Caches/heya-build}/dist}
mkdir -p "$out"
out=$(cd "$out" && pwd)
stage=$(mktemp -d "$out/.mac-release.XXXXXX")
trap 'rm -rf "$stage"' EXIT

name="Heya-$version-$short.dmg"
notes="Heya-$version-$short-release-notes.md"
checksum="$name.sha256"
git show "$commit:apps/desktop/CHANGELOG.md" | awk -v heading="## $version" '
  $0 == heading { found = 1; next }
  /^## / && found { found = 0 }
  found { print; if (NF) content = 1 }
  END { if (!content) exit 1 }
' > "$stage/$notes" || fail "Missing desktop changelog for $version."

HEYA_DIST_OUT="$stage" "$repo/apps/desktop/scripts/build-dist.sh" "$commit"
(
  cd "$stage"
  hdiutil verify "$name"
  shasum -a 256 "$name" | tee "$checksum"
  shasum -a 256 -c "$checksum"
  printf '\n### macOS (Apple silicon)\n\n- Installer: `%s`\n- SHA-256: `%s`\n' \
    "$name" "$(cut -d ' ' -f 1 "$checksum")" >> "$notes"
)

if [ "$publish" = 1 ]; then
  codesign --verify --strict "$stage/$name"
  xcrun stapler validate "$stage/$name"
  spctl -a -t open --context context:primary-signature "$stage/$name"
fi

for file in "$name" "$checksum" "$notes"; do
  cp "$stage/$file" "$out/$file"
  printf '%s\n' "$out/$file"
done

if [ "$publish" = 1 ]; then
  check_tag
  gh release create "$tag" "$stage/$name" "$stage/$checksum" --repo "$github_repo" \
    --target "$commit" --title "Heya $version (Mac)" --notes-file "$stage/$notes" --draft
fi
