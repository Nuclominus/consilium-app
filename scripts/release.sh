#!/bin/sh
# Starts a release: tags the current develop as v<package.json version> and pushes the tag.
# The tag runs .github/workflows/release.yml, which builds, signs and notarizes the app,
# publishes the source snapshot (when vars.PUBLISH_SOURCE is "true") and the release files.
# Usage: npm run release
set -eu

fail() { echo "release: $*" >&2; exit 1; }

cd "$(git rev-parse --show-toplevel)"
[ "$(git branch --show-current)" = develop ] || fail "switch to develop first"
git fetch -q origin develop --tags
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail "commit or stash local changes first"
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/develop)" ] || fail "develop differs from origin/develop, pull first"

version=$(node -p 'require("./package.json").version')
tag="v$version"
if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  fail "$tag already exists: bump the version in package.json (through a pull request) first"
fi

echo "Release $tag from $(git log -1 --format='%h %s')"
printf "Push tag %s? [y/N] " "$tag"
read -r answer
[ "$answer" = y ] || [ "$answer" = Y ] || fail "cancelled"

git tag -a "$tag" -m "Consilium $version"
git push origin "refs/tags/$tag"
echo "Pushed $tag. Follow the build: gh run watch \$(gh run list --workflow release.yml -L 1 --json databaseId -q '.[0].databaseId')"
