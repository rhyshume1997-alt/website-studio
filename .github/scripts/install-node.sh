#!/usr/bin/env bash
# Installs the exact Node version Studio is tested with, from nodejs.org, and refuses to use it
# unless the download matches the SHA-256 committed in .github/node-checksums.txt.
# Replaces actions/setup-node (no third-party action, no cache).
#
# Usage: install-node.sh <version> <platform>   platform: linux-x64 | win-x64
set -euo pipefail
version="$1"
platform="$2"
case "$platform" in
  linux-x64) file="node-v${version}-linux-x64.tar.xz" ;;
  win-x64) file="node-v${version}-win-x64.zip" ;;
  *) echo "Unsupported platform: $platform" >&2; exit 2 ;;
esac
expected="$(awk -v f="$file" '$2 == f { print $1 }' .github/node-checksums.txt)"
if [ -z "$expected" ]; then echo "No committed checksum for $file" >&2; exit 2; fi
dest="${RUNNER_TEMP:?}/node"
mkdir -p "$dest"
curl -fsSL --retry 3 --max-time 300 "https://nodejs.org/dist/v${version}/${file}" -o "$dest/$file"
# Read from standard input: Git Bash on Windows escapes backslash paths in sha256sum output.
actual="$(sha256sum < "$dest/$file" | awk '{ print $1 }')"
if [ "$actual" != "$expected" ]; then
  echo "Checksum mismatch for $file: expected $expected, got $actual. Refusing to use it." >&2
  exit 1
fi
echo "Verified $file ($actual)"
if [ "$platform" = linux-x64 ]; then
  tar -xJf "$dest/$file" -C "$dest"
  bin="$dest/node-v${version}-linux-x64/bin"
else
  powershell -NoProfile -NonInteractive -Command "Expand-Archive -LiteralPath '$(cygpath -w "$dest/$file")' -DestinationPath '$(cygpath -w "$dest")' -Force"
  bin="$dest/node-v${version}-win-x64"
fi
if command -v cygpath >/dev/null 2>&1; then cygpath -w "$bin" >> "${GITHUB_PATH:?}"; else echo "$bin" >> "${GITHUB_PATH:?}"; fi
"$bin/node" --version
