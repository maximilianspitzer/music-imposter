import { betterAuth } from 'better-auth'
import { randomBytes } from 'node:crypto'
import type { Track } from '../shared'
import { GameError } from './game'

export function createAuth(origin: string, clientId: string, secret = randomBytes(32).toString('hex')) {
  return betterAuth({
    baseURL: origin,
    secret,
    session: {
      expiresIn: 8 * 60 * 60,
      cookieCache: { enabled: true, strategy: 'jwe', maxAge: 8 * 60 * 60 },
    },
    telemetry: { enabled: false },
    socialProviders: {
      spotify: {
        clientId,
        disableDefaultScope: true,
        scope: ['user-library-read'],
        mapProfileToUser(profile) {
          // Better Auth needs an email-shaped key. Never request a real email.
          const identity = (profile as { account_id?: string }).account_id || profile.id
          return {
            email: Buffer.from(identity).toString('hex') + '@spotify.invalid',
            name: profile.display_name?.trim().slice(0, 40) || 'Player',
          }
        },
      },
    },
  })
}

type SavedTrack = {
  id: string
  name: string
  artists: { name: string }[]
  is_local?: boolean
  is_playable?: boolean
  duration_ms: number
  external_ids?: { isrc?: string }
}

export async function savedTracks(token: string): Promise<Track[]> {
  const response = await fetch('https://api.spotify.com/v1/me/tracks?limit=50', {
    headers: { Authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(8000),
  }).catch(() => null)
  if (response?.status === 429) throw new GameError('Spotify is busy. Try again in a minute.')
  if (!response?.ok) throw new GameError('Can’t read Liked Songs. Reconnect Spotify.')
  const { items } = await response.json() as { items: { track: SavedTrack | null }[] }
  const tracks = new Map<string, Track>()
  for (const { track } of items) {
    if (!track?.id || track.is_local || track.is_playable === false || track.duration_ms < 30_000) continue
    const artist = track.artists.map(a => a.name).join(', ')
    const key = track.external_ids?.isrc || (artist + ' ' + track.name).toLowerCase()
    tracks.set(key, { id: track.id, title: track.name, artist })
  }
  if (tracks.size < 2) throw new GameError('Like at least two playable songs on Spotify first.')
  return [...tracks.values()]
}
