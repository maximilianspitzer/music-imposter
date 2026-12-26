# Music Imposter

A party game for three or more people. Each player connects Spotify in their own browser. No game accounts.

## Play

1. Add friends by Spotify email in [User Management](https://developer.spotify.com/dashboard/907228c76a504f28a7dfed595c9325eb/users). The game page is public. Spotify restricts access to the app’s approved players.
2. Open [Music Imposter](https://music-imposter.mxsp.workers.dev), choose **Connect with Spotify** and **Create room**. The host needs at least two distinct playable tracks in their 50 most recent Liked Songs.
3. Tap the room code to copy an invitation. Friends open the link, connect and tap **Join**. Use headphones and keep the game open.
4. Start the round. One player hears a different song. After 30 seconds give clues, then vote. The imposter escapes unless they alone have the most votes.

The host can start the next round immediately. Refreshing keeps your seat. If someone leaves during a round, everyone returns to the lobby. The next player becomes host when the host leaves.

## Cloudflare Workers

The `deploy` script runs the project’s `cf` CLI. With Cloudflare signed in, run the following from the project root.

```sh
bun install --frozen-lockfile
bun run deploy --dry-run
bun run deploy
```

The deployed Worker already has its secrets. For a new Worker, create an ignored `.local/worker-secrets.json` with `SPOTIFY_CLIENT_ID` and a stable, random 32-byte `BETTER_AUTH_SECRET` encoded as hex. Run `bun run deploy --secrets-file .local/worker-secrets.json`. Register the exact Spotify redirect URI for the deployment. This one uses `https://music-imposter.mxsp.workers.dev/api/auth/callback/spotify`.

One Durable Object coordinates all rooms for this personal app. It saves membership, track metadata, round state and votes so a restart can resume play. Spotify tokens stay out of room storage. Empty rooms are removed automatically.

## Local setup

Run `bun install --frozen-lockfile` and `bun start`. Open [the local game](http://127.0.0.1:3000/). Local and hosted games have separate rooms and sessions.

This Mac has an ignored `.env` and local certificate. To set up another machine, copy `.env.example` to `.env` and set `SPOTIFY_CLIENT_ID` to the public ID from the [Spotify developer dashboard](https://developer.spotify.com/dashboard). Better Auth uses Spotify authorization code with PKCE. The app does not need a Spotify client secret.

- Register `http://127.0.0.1:3000/api/auth/callback/spotify` exactly. Use the IP address in the browser.
- For phones, set `LAN_URL` to your Mac’s private HTTPS address and port, for example `https://192.168.1.23:3443`. Register the same address with `/api/auth/callback/spotify` appended. Both listeners share rooms. If the IP changes, update the URL, callback and TLS certificate.
- The LAN listener expects `.local/lan.pem` and `.local/lan-key.pem` for that IP. With mkcert, run `mkdir -p .local` and `mkcert -cert-file .local/lan.pem -key-file .local/lan-key.pem 192.168.1.23` using your IP. Phones need to trust the issuer. Keep private keys on the host. The server falls back to loopback when the configured interface is absent.

## Spotify and session behavior

The only requested scope is `user-library-read`. The game reads the host’s Liked Songs when they create a room or take over as host and start a round. Players see Spotify display names and their own assigned track. Only the reveal shows both songs and vote totals.

Spotify’s [Personal API](https://developer.spotify.com/personal/documentation/web-api/reference/get-users-saved-tracks) does not document raw preview URLs. The [Spotify Embed](https://developer.spotify.com/documentation/embeds/references/iframe-api) handles playback on each device. Spotify decides whether to serve a preview or a full track. The game waits for all players to load, then runs one 30-second listening window. If autoplay is blocked, tap play in the embed. A late start or refresh leaves less listening time. Audio never passes through the game server.

Better Auth uses encrypted browser cookies. Sessions last up to eight hours. Restarting the local Bun server also ends its sessions. Leave the room and tap your name to disconnect. You can also [revoke Spotify access](https://www.spotify.com/account/apps/). Inactive seats expire after roughly 35 seconds.

## Checks

- `bun run check` checks TypeScript.
- `bun test` checks the room rules and timing.
- `bun run test:browser` runs a full round in three isolated Chrome sessions with mock Spotify responses and two original Sound test clips. It requires Chrome and takes about 40 seconds.

[Artwork and generation prompt](docs/mascot.md)
