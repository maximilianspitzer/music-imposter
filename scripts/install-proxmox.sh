#!/usr/bin/env bash
set -euo pipefail

# Run inside the Proxmox VM/LXC from the project root:
#   sudo bash scripts/install-proxmox.sh
# Installs Bun if needed, go-librespot into .broadcast/bin, and a systemd unit
# that starts Music Imposter on 0.0.0.0:${PORT:-3000}.

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this script as root (sudo bash scripts/install-proxmox.sh)" >&2
  exit 1
fi
if [ "$(uname -s)" != "Linux" ]; then
  echo "This installer is for Linux (Proxmox VM or LXC)." >&2
  exit 1
fi
if ! command -v systemctl >/dev/null 2>&1; then
  echo "systemd is required for the service install." >&2
  exit 1
fi

root="$(cd "$(dirname "$0")/.." && pwd)"
missing=()
for tool in curl tar unzip mkfifo; do
  command -v "$tool" >/dev/null 2>&1 || missing+=("$tool")
done
if command -v apt-get >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y ca-certificates curl tar unzip coreutils \
    libogg0 libvorbis0a libvorbisenc2 libmpg123-0
  apt-get install -y libasound2t64 || apt-get install -y libasound2 || true
  apt-get install -y libflac14 || apt-get install -y libflac12 || apt-get install -y libflac8 || true
elif [ "${#missing[@]}" -gt 0 ]; then
  echo "Missing required tools: ${missing[*]}" >&2
  exit 1
fi

if ! command -v bun >/dev/null 2>&1; then
  curl -fsSL https://bun.sh/install | bash
  export PATH="$HOME/.bun/bin:$PATH"
fi
bun_bin="$(command -v bun)"
if [ -z "$bun_bin" ]; then
  echo "Bun installation failed; install it from https://bun.sh and re-run." >&2
  exit 1
fi

cd "$root"
"$bun_bin" install --frozen-lockfile
"$bun_bin" run setup:librespot

unit=/etc/systemd/system/music-imposter.service
cat > "$unit" <<EOF
[Unit]
Description=Music Imposter
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$root
ExecStart=$bun_bin src/server/index.ts
Restart=always
RestartSec=2
Environment=HOST=0.0.0.0

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable music-imposter.service
systemctl restart music-imposter.service
sleep 1
systemctl --no-pager --full status music-imposter.service || true

port="$(sed -n 's/^[[:space:]]*PORT[[:space:]]*=[[:space:]]*//p' .env 2>/dev/null | tail -n 1)"
port="${port:-3000}"
echo
echo "Music Imposter is running on port $port."
echo "Open http://<this-server-ip>:$port/pair to pair both Spotify accounts."
