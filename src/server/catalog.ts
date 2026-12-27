import { randomInt } from 'node:crypto'
import { isSource, type Source } from '../genres'
import { CLIP_MS, type Track } from '../shared'
import { GameError } from './game'

const pairs: Record<Exclude<Source, 'mix' | 'liked'>, [string, string]> = {
  metal: ['classical', 'metal'],
  techno: ['jazz', 'techno'],
  dubstep: ['country', 'dubstep'],
  reggae: ['opera', 'reggae'],
  punk: ['folk', 'punk'],
}

type SpotifyTrack = {
  id: string
  name: string
  artists: { name: string }[]
  album?: { release_date?: string }
  external_ids?: { isrc?: string }
  is_local?: boolean
  is_playable?: boolean
  restrictions?: { reason: string }
  duration_ms: number
}

async function catalog<T>(token: string, path: string): Promise<T> {
  const response = await fetch('https://api.spotify.com/v1/' + path, {
    headers: { Authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(8000),
  }).catch(() => null)
  if (response?.status === 429) throw new GameError('Spotify is busy. Try again in a minute.')
  if (response?.status === 401 || response?.status === 403) throw new GameError('Reconnect Spotify to start a round.')
  if (!response?.ok) throw new GameError('Can’t reach Spotify. Try again.')
  return response.json() as Promise<T>
}

async function search(token: string, genre: string) {
  // Scatter picks across the top 50 without a separate pagination request.
  const query = new URLSearchParams({
    type: 'track', q: 'genre:' + genre, limit: '10', offset: String(randomInt(5) * 10),
  })
  const result = await catalog<{ tracks: { items: (SpotifyTrack | null)[] } }>(token, 'search?' + query)
  return result.tracks.items
}

function candidates(items: (SpotifyTrack | null)[], recent: readonly string[]) {
  return items.flatMap(song => {
    if (!song?.id || !song.name || !song.artists?.length || song.is_local || song.is_playable === false ||
        song.restrictions?.reason || !(song.duration_ms >= CLIP_MS + 15_000)) return []
    const artists = song.artists.map(a => a.name)
    return [{
      track: { id: song.id, title: song.name, artist: artists.join(', '), durationMs: song.duration_ms },
      artists: artists.map(name => name.toLowerCase()),
      title: song.name.toLowerCase().split(/\s+(?:-|\()/)[0].trim(),
      isrc: song.external_ids?.isrc?.toUpperCase(),
      year: Number(song.album?.release_date?.slice(0, 4)),
      lastPlayed: recent.lastIndexOf(song.id),
    }]
  })
}

async function pools(token: string, source: Source, recent: readonly string[]) {
  if (source === 'liked') {
    const liked = await catalog<{ items: { track: SpotifyTrack | null }[] }>(token, 'me/tracks?limit=50')
    const songs = candidates(liked.items.map(item => item.track), recent)
    return [songs, songs]
  }
  const options = Object.values(pairs)
  const genres = source === 'mix' ? options[randomInt(options.length)] : pairs[source]
  return Promise.all(genres.map(async genre => candidates(await search(token, genre), recent)))
}

export async function pickSongs(
  token: string, source: Source, recent: readonly string[] = [], full = false,
): Promise<{ common: Track; odd: Track }> {
  if (!isSource(source)) throw new GameError('Choose a music source.')
  const [left, right] = await pools(token, source, recent)
  let best: { shared: number; repeats: number; lastPlayed: number; era: number; gap: number } | undefined
  const choices: [Track, Track][] = []
  for (const a of left) for (const b of right) {
    if (a.track.id === b.track.id || a.title === b.title || (a.isrc && a.isrc === b.isrc)) continue
    const sharedArtist = a.artists.some(name => b.artists.includes(name))
    if (sharedArtist && source !== 'liked') continue
    // Personal artist profiles omit genre tags. For likes, prefer unrelated
    // artists first, then fresh tracks, then different eras.
    const decades = Math.floor(Math.abs(a.year - b.year) / 10) || 0
    const rank = {
      shared: Number(sharedArtist),
      repeats: Number(a.lastPlayed >= 0) + Number(b.lastPlayed >= 0),
      lastPlayed: Math.max(a.lastPlayed, b.lastPlayed),
      era: source === 'liked' ? Math.min(decades, 2) : 0,
      gap: full ? Math.floor(Math.abs(a.track.durationMs - b.track.durationMs) / 10_000) : 0,
    }
    const order = !best ? -1 : rank.shared - best.shared || rank.repeats - best.repeats ||
      rank.lastPlayed - best.lastPlayed || best.era - rank.era || rank.gap - best.gap
    if (order > 0) continue
    if (order < 0) choices.length = 0
    best = rank
    choices.push([a.track, b.track])
  }
  if (!choices.length) throw new GameError(source === 'liked'
    ? 'Need two distinct Liked Songs. Try Genre mix.'
    : 'No contrasting songs found. Try another mix.')
  const [a, b] = choices[randomInt(choices.length)]
  return randomInt(2) ? { common: a, odd: b } : { common: b, odd: a }
}
