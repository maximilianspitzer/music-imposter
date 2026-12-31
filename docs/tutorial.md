# Music Imposter — Setup Tutorial

This guide walks through running Music Imposter **locally on your computer** and then **on a Proxmox VM or LXC**. The server plays music through two local Spotify broadcaster accounts, so players only need a browser and headphones.

## What you need

- A computer or Proxmox server that can stay awake during games.
- [Bun](https://bun.sh) (the installer script sets it up for you).
- Two **Spotify Premium** accounts for full games:
  - **Host** — plays the song everyone else hears, and supplies catalog search / Liked Songs.
  - **Co-host** — plays the imposter’s song.
- A second account is only needed for full rounds. You can test with one account by pairing just **Host** and using `/?test=1`.
- Phones/computers on the same network, or a private tunnel such as Tailscale for remote players.

> **Spotify account note:** Spotify recently restricted audio-key delivery for newer accounts in librespot/go-librespot. If playback fails with `audio key error 0 1` in the logs, that account is affected; use an older Premium account.

---

## Part 1 — Run it locally

These steps work on macOS and Linux.

### 1. Get the code

The repo is private. Clone it with GitHub authentication, or use the copy already on this machine:

```sh
git clone https://github.com/maximilianspitzer/music-imposter.git
cd music-imposter
```

If you use SSH, the clone URL is `git@github.com:maximilianspitzer/music-imposter.git`.

### 2. Install dependencies and `go-librespot`

```sh
bun install --frozen-lockfile
```

Install `go-librespot` into the project folder (nothing is linked globally):

- **Linux:** `bun run setup:librespot` downloads the latest Linux release into `.broadcast/bin/`.
- **macOS:** copy a Homebrew build into the project, then remove the global formula:

```sh
brew install go-librespot
bun run setup:librespot
brew uninstall go-librespot
```

The server automatically uses `.broadcast/bin/go-librespot`.

### 3. Start the server

```sh
bun start
```

You should see something like:

```text
Music Imposter http://127.0.0.1:3000/
Invite friends (en0) http://192.168.1.50:3000/
Pair Spotify broadcasters at http://192.168.1.50:3000/pair
Listening on 0.0.0.0:3000
```

The server binds to `0.0.0.0:3000` by default, so phones on the same Wi-Fi can open it. Keep this terminal open; it is the server log.

### 4. Pair the Spotify accounts

Open **http://localhost:3000/pair** on the computer running the server, or `http://<your-lan-ip>:3000/pair` from another device.

![Pairing page with Host ready and Co-host waiting for approval](./images/pair-pairing.png)

Each card shows what to do:

1. **Host:** click **Approve in Spotify**, sign into the first Premium account and approve the code.
2. **Co-host:** click **Approve in Spotify**, sign into the **second, different** Premium account and approve the code.

Wait for both cards to show **Ready** (clicking refresh or waiting a few seconds updates the page automatically):

![Pairing page with both broadcasters ready](./images/pair-ready.png)

Credentials are saved locally under `.broadcast/host/` and `.broadcast/cohost/` with private permissions. They are not sent to players. After the first pairing you do not need to sign in again on every restart.

> **One-account test:** you can skip Co-host for now. Pairing Host alone is enough to try the test playback below.

### 5. Run the 30-second test

Open **http://localhost:3000/?test=1**, enter a name and tap **Test playback**.

- The first track load can take 5–10 seconds while Spotify fetches and decrypts the audio. This is normal.
- You should then see the spinning record and a 30-second countdown, and hear music.
- If the browser blocks sound, tap **Enable audio**.
- If the round fails, check the server terminal for `[broadcast]` lines.

This solo test exercises the real path: Spotify pairing → catalog search → go-librespot PCM → server relay → browser audio. It uses only the **Host** broadcaster, so one account is enough.

### 6. Play a round

Open **http://localhost:3000** (or your server’s LAN address), enter your name and choose **Create room**.

1. Tap the room code to copy the invite link.
2. Friends open the link, enter a name and tap **Join**.
3. The host picks a music source and **Start round**:

![Lobby with room code, players, music source and start button](./images/game-room.png)

4. Everyone puts on headphones. While loading, the page shows `x of y ready`, then **Starting Spotify…**.
5. During the round, each player hears their assigned track; one player (the imposter) hears the other track:

![Listening screen with spinning record and 30-second countdown](./images/game-listening.png)

6. Talk clues without naming the song, then vote. When everyone has voted, the reveal shows the imposter and both songs. The host can immediately start the next round.

Rules in brief:

- At least 3 players.
- 30-second clips by default, or **Full songs** (the host can tap **Vote now** to end early).
- The imposter escapes unless they alone have the most votes.
- Refreshing keeps your seat. Someone leaving during a round returns everyone to the lobby.
- Only **one room** can play a round at a time; other rooms are asked to wait until it ends.

### Local settings and resetting

Everything is optional; copy `.env.example` to `.env` only if you need to change something.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP/WebSocket port |
| `HOST` | `0.0.0.0` | Bind address; set `127.0.0.1` for loopback only |
| `PUBLIC_URL` | auto | URL used in invite links, e.g. a Tailscale or reverse-proxy URL |
| `BROADCASTER_DIR` | `.broadcast` | Config, credentials and cache folder |
| `LIBRESPOT_BIN` | `.broadcast/bin/go-librespot` or PATH | Path to go-librespot |
| `BROADCASTER_PORT_BASE` | `3678` | Local control ports Host/Co-host use (`3678`/`3679`) |
| `BROADCASTER_DRIVER=mock` | off | Fake broadcasters for UI work without Spotify |

**Reset a paired account:** stop the server, delete `.broadcast/host/state.json` (or `.broadcast/cohost/state.json`), start the server and pair again at `/pair`.

**Restart behavior:** rooms and players are in memory, so a server restart clears active rooms. Spotify pairing files survive restarts. On startup go-librespot may spend 5–40 seconds connecting to Spotify’s access points before the card turns Ready.

---

## Part 2 — Run it on Proxmox

You can use a **Debian LXC container** (lightweight, recommended) or a small **VM**. No sound card or USB passthrough is needed: go-librespot writes PCM to a local pipe and the server relays it.

### 1. Create the VM or LXC in Proxmox

Recommended resources:

- **Cores:** 2
- **Memory:** 1024 MB
- **Disk:** 4–8 GB
- **Network:** your existing bridge (`vmbr0`), reachable from your phones on the LAN

#### LXC (recommended)

1. In the Proxmox web UI, go to **Datacenter → your node → local → CT Templates → Templates** and download a **Debian 12 or 13 standard** template (if not already present).
2. Click **Create CT**.
3. **General:** hostname `music-imposter`, set a root password (or SSH key).
4. **Template:** choose the Debian template.
5. **Disks:** 4–8 GB.
6. **CPU:** 2 cores. **Memory:** 1024 MB.
7. **Network:** bridge `vmbr0`, IPv4 DHCP or a static address on your LAN. Note the address you choose.
8. **DNS:** default is fine. Finish and start the container.
9. Open the container **Console**. An unprivileged container is fine; no extra features/nesting are needed for the native install.

#### VM alternative

Create a normal Proxmox VM, install Debian from an ISO, and give it the same resources and a LAN address. Everything after this is identical.

### 2. Install from inside the VM/LXC

Log in as root (console or `ssh root@<container-ip>`).

```sh
apt update && apt install -y git
git clone https://github.com/maximilianspitzer/music-imposter.git /opt/music-imposter
cd /opt/music-imposter
```

Because the repo is private, GitHub will ask for a username and a **personal access token** with repo access, or you can add an SSH key and use the SSH clone URL. Alternatively give the person/account collaborator access to the repo on GitHub first.

Run the one-shot installer:

```sh
bash scripts/install-proxmox.sh
```

It installs Bun if missing, installs the native libraries go-librespot needs, installs go-librespot into `/opt/music-imposter/.broadcast/bin/`, writes `/etc/systemd/system/music-imposter.service`, enables it to start at boot, and starts it on port `3000`.

Check that it is running:

```sh
systemctl status music-imposter
journalctl -u music-imposter -f
```

Leave the journal open while pairing to watch for `[broadcast]` lines.

Find the container/VM address if you do not know it:

```sh
hostname -I
```

### 3. Pair, test and play

1. On your phone or laptop, open `http://<container-ip>:3000/pair`.
2. Pair **Host** with one Premium account and **Co-host** with the second account (or Host only for the solo test).
3. Wait for both cards to show **Ready**.
4. Open `http://<container-ip>:3000/?test=1` and tap **Test playback** to verify audio.
5. Open `http://<container-ip>:3000/`, create a room, and play.

If Proxmox or a VLAN firewall is enabled, allow TCP port `3000` to the container/VM. Phones must be on the same network (or use a tunnel below).

### 4. Optional: Docker Compose on Proxmox

If you already have a Docker host/VM (or install Docker in a Debian VM), you can run the app as a container instead of the systemd install:

```sh
git clone https://github.com/maximilianspitzer/music-imposter.git /opt/music-imposter
cd /opt/music-imposter
docker compose up -d --build
docker compose logs -f
```

- Port `3000` is published on the host.
- Pairing credentials and caches live in the `music-imposter-data` volume (`/data` inside the container), so they survive rebuilds.
- Update with `git pull && docker compose up -d --build`.
- If players use a tunnel/proxy, set `PUBLIC_URL` in `compose.yaml` before starting.

> Docker inside an LXC container needs nesting enabled; the native systemd install in Part 2 is simpler inside an LXC.

### 5. Players outside your home network

On the LAN, plain `http://<server-ip>:3000` is enough — browser audio and WebSockets work over HTTP.

For remote players, use a private tunnel rather than exposing the server publicly:

- **Tailscale (easiest):** install Tailscale in the VM/LXC (and on the players’ phones/computers). Use `http://<tailscale-ip>:3000`; the Tailscale interface is picked up in the startup log. You can set `PUBLIC_URL=http://<tailscale-ip>:3000` in `.env` (or compose) so invite links always use the Tailscale address.
- **HTTPS tunnel/reverse proxy:** e.g. `tailscale serve`, Caddy, or another reverse proxy. Set `PUBLIC_URL=https://your-host` in `.env` (or compose) so invite links and cookies use HTTPS. The app honors `X-Forwarded-Host` and `X-Forwarded-Proto`.

> The app has no login or password. Anyone who can reach the URL can join rooms, and `/pair` is open on the network. Keep it on your LAN/Tailscale; do not expose it to the public internet.

### 6. Updating the server

Native systemd install:

```sh
cd /opt/music-imposter
git pull
bash scripts/install-proxmox.sh
```

This reinstalls dependencies, refreshes go-librespot and restarts the service. Your `.broadcast/` credentials stay intact.

Docker Compose:

```sh
cd /opt/music-imposter
git pull
docker compose up -d --build
```

### 7. Troubleshooting

| Symptom | What to check |
| --- | --- |
| `/pair` card stays on “Starting…” / “Connecting…” | go-librespot can take up to ~40s to connect to Spotify access points after a restart. Watch `journalctl -u music-imposter -f` or the local terminal. |
| No pairing link appears | Make sure the service is running; restart it to request a fresh device code. Check the logs for `spotify.com/pair?code=...`. |
| `audio key error 0 1` in logs | That Spotify account is too new for librespot’s audio key flow. Try an older Premium account. |
| `go-librespot isn’t installed` | Run `bun run setup:librespot` (or `bash scripts/install-proxmox.sh`). |
| Round fails/cancels while loading | Check the server log for `[broadcast]` errors. Make sure neither broadcaster account is playing on another Spotify device. Try again; the first track fetch can take several seconds. |
| `Another round is playing right now` | Only one room can broadcast a round at a time. Wait for the other round to finish. |
| No sound on a phone | Tap **Enable audio**. Keep the page in the foreground and the phone awake. Reload the page, then tap Enable audio if prompted. |
| Crackles or overlaps | Hard-refresh the page so the browser loads the latest client; keep Wi-Fi strong. |
| Phone can’t open the URL | Use the server’s LAN IP (not `localhost`), confirm `HOST=0.0.0.0`, check Proxmox firewall allows TCP 3000, and check the phone is on the same network. |
| Need to unpair an account | Stop the service, remove `.broadcast/host/state.json` (or `.broadcast/cohost/state.json`), start it again and open `/pair`. For Docker, remove the file inside the `music-imposter-data` volume. |
| Port 3000 already used | Set `PORT=3001` in `.env` (native) or edit the port mapping in `compose.yaml`, then restart. |

### 8. Where things live

- `.broadcast/bin/go-librespot` — project-local broadcaster binary.
- `.broadcast/host/` and `.broadcast/cohost/` — config, FIFO, cache and `state.json` credentials.
- Proxmox service: `/etc/systemd/system/music-imposter.service`.
- Docker data: named volume `music-imposter-data` mounted at `/data`.
- Source code and tests: `src/`, `tests/`. Run `bun run check`, `bun test`, and `bun run test:browser` if you change anything.

Enjoy the game!
