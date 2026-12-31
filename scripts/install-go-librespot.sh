#!/usr/bin/env bash
set -euo pipefail

# Installs go-librespot into .broadcast/bin so nothing is linked globally.
# Linux downloads the latest release. macOS copies an existing Homebrew build
# (install it first with `brew install go-librespot`; the formula can be
# uninstalled afterwards).
root="$(cd "$(dirname "$0")/.." && pwd)"
dest="$root/.broadcast/bin"
mkdir -p "$dest"

os="$(uname -s)"
if [ "$os" = "Darwin" ]; then
  if ! command -v brew >/dev/null 2>&1; then
    echo "Homebrew is needed to obtain go-librespot on macOS." >&2
    exit 1
  fi
  prefix="$(brew --prefix go-librespot 2>/dev/null || true)"
  if [ -z "$prefix" ] || [ ! -x "$prefix/bin/go-librespot" ]; then
    echo "Run 'brew install go-librespot' first, then re-run this script." >&2
    exit 1
  fi
  cp "$prefix/bin/go-librespot" "$dest/go-librespot"
  chmod 0755 "$dest/go-librespot"
  echo "Installed $dest/go-librespot"
  echo "You can now remove the global formula: brew uninstall go-librespot"
  "$dest/go-librespot" --version 2>/dev/null || true
  exit 0
fi

if [ "$os" != "Linux" ]; then
  echo "Unsupported OS: $os" >&2
  exit 1
fi

case "$(uname -m)" in
  x86_64|amd64) arch="x86_64" ;;
  aarch64|arm64) arch="arm64" ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

url="https://github.com/devgianlu/go-librespot/releases/latest/download/go-librespot_linux_${arch}.tar.gz"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
echo "Downloading $url"
curl -fsSL "$url" | tar -xz -C "$tmp"
binary="$(find "$tmp" -type f -name go-librespot | head -n 1)"
if [ -z "$binary" ]; then
  echo "go-librespot binary not found in archive" >&2
  exit 1
fi
install -m 0755 "$binary" "$dest/go-librespot"
echo "Installed $dest/go-librespot"
"$dest/go-librespot" --version 2>/dev/null || true
