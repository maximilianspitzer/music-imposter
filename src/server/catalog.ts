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

export type CatalogTrack = {
  id: string
  title: string
  artist: string
  artists: string[]
  durationMs: number
  year?: number
  isrc?: string
}

export type CatalogSource = {
  searchGenre(genre: string, offset: number): Promise<CatalogTrack[]>
  likedTracks(): Promise<CatalogTrack[]>
}

type Candidate = {
  track: Track
  artists: string[]
  title: string
  isrc?: string
  year: number
  lastPlayed: number
}

function candidates(items: CatalogTrack[], recent: readonly string[]): Candidate[] {
  return items.flatMap(item => {
    if (!item.id || !item.title || !item.artists?.length || !(item.durationMs >= CLIP_MS + 15_000)) return []
    return [{
      track: { id: item.id, title: item.title, artist: item.artist, durationMs: item.durationMs },
      artists: item.artists.map(name => name.toLowerCase()),
      title: item.title.toLowerCase().split(/\s+(?:-|\()/)[0].trim(),
      isrc: item.isrc?.toUpperCase(),
      year: item.year ?? 0,
      lastPlayed: recent.lastIndexOf(item.id),
    }]
  })
}

async function pools(catalog: CatalogSource, source: Source, recent: readonly string[]) {
  if (source === 'liked') {
    const songs = candidates(await catalog.likedTracks(), recent)
    return [songs, songs]
  }
  const options = Object.values(pairs)
  const genres = source === 'mix' ? options[randomInt(options.length)] : pairs[source]
  return Promise.all(genres.map(async genre =>
    candidates(await catalog.searchGenre(genre, randomInt(5) * 10), recent)))
}

export async function pickSongs(
  catalog: CatalogSource, source: Source, recent: readonly string[] = [], full = false,
): Promise<{ common: Track; odd: Track }> {
  if (!isSource(source)) throw new GameError('Choose a music source.')
  const [left, right] = await pools(catalog, source, recent)
  let best: { shared: number; repeats: number; lastPlayed: number; era: number; gap: number } | undefined
  const choices: [Track, Track][] = []
  for (const a of left) for (const b of right) {
    if (a.track.id === b.track.id || a.title === b.title || (a.isrc && a.isrc === b.isrc)) continue
    const sharedArtist = a.artists.some(name => b.artists.includes(name))
    if (sharedArtist && source !== 'liked') continue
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
