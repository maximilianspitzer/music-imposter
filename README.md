# Music Imposter

A party game for three or more people. It runs entirely on your own machine (for example a Proxmox VM or LXC). Two Spotify Premium broadcaster accounts on the server play the two tracks; players only enter a name and listen in their browser. No player needs a Spotify account.

**New here?** Follow the step-by-step [setup tutorial with screenshots](docs/tutorial.md) for local and Proxmox setup.

## How it works

- The Bun server in `src/server` runs the game, the WebSocket audio relay and two `go-librespot` daemons: a **Host** broadcaster for everyone else’s song and a **Co-host** broadcaster for the imposter’s song.
- Each `go-librespot` daemon writes raw PCM to a local FIFO. The server stores 100 ms frames, sends each player only their assigned role’s stream (Host → common, Co-host → odd) about 1.5 s ahead of playback time, and keeps everyone on one shared `startAt`.
- Tracks are preloaded paused while players are still connecting, so starting the round after everyone is ready takes about a second rather than waiting for track loading.
- Players get an anonymous browser cookie for their seat and enter a display name. Host rotation, rooms, voting and rematch rules are unchanged.
- Catalog search and Liked Songs use the Host broadcaster’s active Spotify session through go-librespot’s internal API. Liked Songs comes from that account’s 50 latest likes.
- By default the server binds `0.0.0.0:3000` so phones on the LAN can open it; invite links use the address you opened the page with (or the server’s LAN IP when browsing from localhost).

## Play

1. Open the game on the server, enter your name and choose **Create room**.
2. Tap the room code to copy an invitation. Friends open the link, enter their name and tap **Join**. Use headphones and keep the game open.
3. Pick **Genre mix**, a specific pair of genres, or **Liked Songs**. The host taps **Start round** once for everyone. One player hears a different song. Leave the game in the foreground. If the browser blocks sound, tap **Enable audio**.
4. Give clues without naming the song, then vote. The imposter escapes unless they alone have the most votes.

Rounds last 30 seconds by default. **Full songs** plays from the beginning and opens voting when the longer track ends. The host can tap **Vote now** to end a full round early.

The host can start the next round immediately. Refreshing keeps your seat. If someone leaves during a round, everyone returns to the lobby. The next player becomes host when the host leaves.

## Server setup (Proxmox VM / LXC)

Create a small Debian VM or LXC (1–2 vCPU, 512 MB–1 GB RAM, ~5 GB disk, LAN access). No sound card is needed; the audio backend is a pipe.

From the project directory inside the VM/LXC (root):

```sh
sudo bash scripts/install-proxmox.sh
```

This installs Bun if needed, installs `go-librespot` into the project-local `.broadcast/bin/`, installs and starts the `music-imposter.service` systemd unit on port 3000, and prints the status. No `.env` is required for a normal LAN setup.

Manual setup is also fine:

```sh
curl -fsSL https://bun.sh/install | bash   # in a new shell afterwards
bun install --frozen-lockfile
bun run setup:librespot
bun start
```

`bun run setup:librespot` installs `go-librespot` into `.broadcast/bin/`: on Linux it downloads the latest release; on macOS it copies a Homebrew build (`brew install go-librespot`, run the script, then `brew uninstall go-librespot`). The server picks up `.broadcast/bin/go-librespot` automatically, or set `LIBRESPOT_BIN`. Shared codec libraries such as flac/libvorbis/mpg123 stay in the system package manager.

### Configuration

All settings are optional. Copy `.env.example` to `.env` only if you want to change defaults.

- `PORT` — HTTP port, default `3000`
- `HOST` — bind address, default `0.0.0.0` (set `127.0.0.1` for loopback only)
- `PUBLIC_URL` — optional URL to put in invite links, e.g. a Tailscale name or HTTPS reverse proxy; otherwise derived from the request/LAN
- `BROADCASTER_DIR` — config/cache directory, default `.broadcast`
- `LIBRESPOT_BIN` — path to `go-librespot`; default `.broadcast/bin/go-librespot` if present, otherwise `PATH`
- `BROADCASTER_PORT_BASE` — local API ports for Host/Co-host, default `3678`/`3679`
- `BROADCASTER_DRIVER=mock` — synthetic tone generators for UI work/tests

### Docker Compose alternative

If you prefer containers on the Proxmox host or VM:

```sh
docker compose up -d --build
```

The compose file maps port `3000` and keeps `.broadcast` credentials in the `music-imposter-data` volume. The `Dockerfile` builds the Linux `go-librespot` binary into the image. Set `PUBLIC_URL` in `compose.yaml` if players use a tunnel or proxy.

### Pair the two Spotify accounts

1. Start the server (`sudo bash scripts/install-proxmox.sh`, or `bun start`, or `docker compose up -d`).
2. Open `http://<server-ip>:3000/pair` on your phone or computer.
3. Each card shows a pairing link/code for **Host** and **Co-host**. Sign in with the two different Spotify Premium accounts and approve both.
4. Credentials are saved under `.broadcast/host` and `.broadcast/cohost` (or the `/data` volume) with private permissions. No credentials or tokens are sent to players.
5. Reload `/pair` until both cards say **Ready**.

Only the Host account is used for catalog search and Liked Songs (via go-librespot’s search and context endpoints; metadata is capped at 50 tracks). Both accounts need Premium. Spotify recently restricted audio-key delivery for newer accounts in librespot/go-librespot; if playback fails with `audio key error 0 1`, that account cannot be used with librespot. Log in with an older account or expect to switch music sources.

**One-account check.** Pair only **Host**, then open `/?test=1` and tap **Test playback**. Solo test rounds always use the Host broadcaster’s common track and never start the Co-host process, so one Premium account is enough to verify pairing, catalog search, PCM relay and browser audio. A real round needs a second, distinct Premium account for the imposter track; one Spotify account cannot play two different tracks at once.

**Before a full game.** Both cards should say **Ready**, and players need to be able to reach the server address. Only one room can broadcast a round at a time. To reset a paired account, stop the service, delete `.broadcast/host/state.json` (or `.broadcast/cohost/state.json`), start it again and pair at `/pair`. For players outside the LAN, expose the server through a private tunnel such as Tailscale or a reverse proxy and optionally set `PUBLIC_URL`; plain HTTP on the LAN is enough for browser audio. Remember to allow the port through the Proxmox firewall.

## Local development

```sh
bun install --frozen-lockfile
bun start
```

Open http://127.0.0.1:3000/. By default the server expects `go-librespot` and creates config/FIFOs under `.broadcast/`. For UI work without Spotify broadcasters:

```sh
HOST=127.0.0.1 BROADCASTER_DRIVER=mock bun start
```

The mock driver supplies two fixed mock tracks for catalog searches and Liked Songs, so no Spotify account is needed for UI work.

### Phone test

Open `http://<server-ip>:3000/?test=1`, enter a name and tap **Test playback**. It starts a private 30-second one-person round through the real local broadcasters and relay without voting.

## Spotify behavior and diagnostics

`go-librespot` exposes each broadcaster as a Spotify Connect device on the server. The server controls it through its local API, reads PCM from its FIFO and pauses it at round end. Spotify’s own app or OS controls can still interrupt that account’s playback; if no account is active elsewhere, the broadcasters stay idle between rounds. Only one room can play a round at a time; other rooms are told to wait until it ends.

**Timing.** As soon as a round is created, the server tells both broadcasters to load their assigned track paused at the clip position. Players connect their audio socket and unlock AudioContext while that loads. Once everyone is ready and both tracks report cued, the server resumes both, waits for the first 100 ms frame from each, then sets one shared `startAt` 1.2 s in the future. Frames are paced to browsers roughly 1.5 s ahead of their playback time. Browsers anchor `startAt` once to their AudioContext clock and schedule each frame contiguously at `startAt + seq * 100 ms`. A late connection or refresh resumes from the current frame instead of replaying the beginning.

**Audio recovery.** If the browser blocks audio, tap **Enable audio**; the page reconnects to the audio socket and resumes from the current position. The server waits up to 45 seconds during loading, up to 25 seconds for tracks to preload and up to 30 seconds for the first frames; failures cancel the round with a message. Server logs include `[broadcast]` errors and daemon output. Playback errors cancel the round cleanly and are logged with the slot and detail.

**Permissions and privacy.** Players have no Spotify login and no password. The server stores one HttpOnly cookie per browser for 30 days and keeps names in memory with room seats. The host and co-host broadcasters are the only Spotify sessions, stored on the server only. Liked Songs reads the Host account’s latest likes. The reveal shows both song titles, artists and vote counts.

**Policy note.** `go-librespot` is an unofficial Spotify client. Using it for synchronized group playback is likely against Spotify’s terms, and Spotify may change its protocol at any time. This is intended as a private personal project on your own network.

**Persistence.** The local Bun server keeps rooms and seats in memory. Restarting it clears active rooms and players re-enter names; `.broadcast/` credentials survive restarts.

## Checks

- `bun run check` checks TypeScript.
- `bun test` checks room rules, catalog selection, PCM decoding, broadcaster preloading, pacing, routing and synchronization.
- `bun run test:browser` uses isolated Chrome sessions against `tests/browser/mock-server.ts` with the mock broadcaster. It covers name entry, invitations, a timed round with voting and rematch, a four-player full round with host early-end, and the solo test round. Requires Chrome.

[Artwork and generation prompt](docs/mascot.md)
