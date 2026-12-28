# Music Imposter

A party game for three or more people. Each player connects a separate Spotify Premium account in their own browser. No game accounts.

## Play

1. Add friends by full name and exact Spotify email in [User Management](https://developer.spotify.com/dashboard/907228c76a504f28a7dfed595c9325eb/users). The game page is public. Spotify restricts access to the app’s approved players.
2. Open [Music Imposter](https://music-imposter.mxsp.workers.dev), choose **Connect with Spotify** and **Create room**. The buttons appear once Spotify has connected to this browser.
3. Tap the room code to copy an invitation. Friends open the link, connect and tap **Join**. Use headphones and keep the game open.
4. Pick **Genre mix**, a specific pair of genres, or **Liked Songs**. The host taps **Start round** once for everyone. One player hears a different song. Leave the game in the foreground. If your browser blocks sound, tap **Enable audio**.
5. Give clues without naming the song, then vote. The imposter escapes unless they alone have the most votes.

Rounds last 30 seconds by default, using an excerpt from a full Spotify stream. **Full songs** plays from the beginning and opens voting when the longer track ends. The host can tap **Vote now** to end a full round early.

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

The [Web Playback SDK](https://developer.spotify.com/personal/documentation/web-playback-sdk) creates a local Spotify Connect device. Each browser uses its own account. Starting a round can interrupt that account’s playback on another device. No widget, audio relay or stored recordings are involved. The game shows the same record on every phone. Spotify’s own app and OS controls may still identify the song.

**Timing.** Joining or creating a room activates the browser player. Each browser starts its assigned track directly at the shared launch time. The server waits until every SDK reports an advancing playback position before starting the timer. Early players pause if another phone needs time to start. Clients use low-latency clock samples, correct drift above half a second and stop at the room deadline. Bluetooth, network buffering and browser restrictions can still affect audible sync.

**Phone test.** Open [Test playback](https://music-imposter.mxsp.workers.dev/?test=1) in a regular browser and connect Spotify. Leave any existing room, then tap Test playback. The same player runs for 30 seconds in a private one-person room without voting. If the SDK reports an error, the detailed message stays on the test phone. The Worker receives only a category.

**Playback recovery.** If the browser blocks autoplay, tap Enable audio. On other failures the affected phone shows a short code and Retry audio. The room waits up to 45 seconds in each startup phase. An early player may hear 1.2 seconds before the game pauses to wait for the other phones.

**Diagnostics.** Filter Cloudflare Worker logs for `spotify-audio`. Group by `roundTime` and `seat` (host is 1). Compare `launchDeltaMs` across seats. Times reflect server receipt and can include network delay. A successful HTTP response only confirms that Spotify accepted a command. Look for each SDK’s playing event, followed by any hold, blocked, retry or failure events. The app records predefined codes and counts without track IDs, device IDs, credentials or player names.

**Music.** Genre mix chooses two contrasting styles, randomly assigns one to the imposter and avoids shared artists. Liked Songs draws from the host’s 50 latest likes and favors different artists and release eras. The game prefers fresh tracks and similar durations for full songs. Each browser receives only its own track ID and duration during listening. The reveal includes both song titles, artists and vote counts.

**Permissions.** Spotify sign-in requests `streaming`, `user-read-private` and `user-read-email` for the [SDK](https://developer.spotify.com/personal/documentation/web-playback-sdk/howtos/web-app-player), `user-modify-playback-state` to target the browser device, and `user-library-read` for Liked Songs. The app uses the Spotify account ID for identity. The authenticated, same-origin token endpoint only returns the current player’s access token to the SDK. It never returns the refresh token.

Better Auth uses encrypted browser cookies. Sessions last up to eight hours. Restarting the local Bun server also ends its sessions. Leave the room and tap your name to disconnect. You can also [revoke Spotify access](https://www.spotify.com/account/apps/). Inactive seats expire after roughly 35 seconds.

## Checks

- `bun run check` checks TypeScript.
- `bun test` checks the room rules, timing, song selection and Premium player controls.
- `bun run test:browser` uses isolated Chrome sessions with a mock Spotify SDK and two original Sound test clips. It covers host-started playback, voting, a four-player full-song round with a late gesture, drift correction, a Free account and token isolation. It requires Chrome and takes about a minute.

[Artwork and generation prompt](docs/mascot.md)
