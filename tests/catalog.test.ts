import { expect, test } from 'bun:test'
import { isSource } from '../src/genres'
import { pickSongs, type CatalogSource, type CatalogTrack } from '../src/server/catalog'
import { GameError } from '../src/server/game'

function song(id: string, artist = id, year = 2020, seconds = 180): CatalogTrack {
  return {
    id, title: 'Track ' + id, artist, artists: [artist],
    durationMs: seconds * 1000, year,
  }
}

function source(options: {
  search?: (genre: string, offset: number) => CatalogTrack[]
  liked?: () => CatalogTrack[]
}) {
  const calls: { type: 'search' | 'liked'; genre?: string; offset?: number }[] = []
  const catalog: CatalogSource = {
    async searchGenre(genre, offset) {
      calls.push({ type: 'search', genre, offset })
      return options.search?.(genre, offset) ?? []
    },
    async likedTracks() {
      calls.push({ type: 'liked' })
      return options.liked?.() ?? []
    },
  }
  return { catalog, calls }
}

test('Genre mix only needs two track searches and no Liked Songs', async () => {
  const { catalog, calls } = source({
    search: genre => [song(genre, 'Band ' + genre)],
  })
  const { common, odd } = await pickSongs(catalog, 'mix')
  expect(calls).toHaveLength(2)
  expect(common.id).not.toBe(odd.id)
  for (const call of calls) {
    expect(call.type).toBe('search')
    expect(call.genre).toMatch(/^[a-z]+$/)
    expect(call.offset).toBeGreaterThanOrEqual(0)
    expect(call.offset).toBeLessThanOrEqual(40)
  }
})

test('named pairs exclude duplicates, shared artists, recent tracks and short songs', async () => {
  const a = song('a')
  const b = song('b', 'Second', 2000, 45)
  const { catalog } = source({
    search: genre => genre === 'classical' ? [a] : [
      song('banned', 'Banned', 2000, 30),
      song('short', 'Short', 2000, 44),
      { ...song('duplicate'), title: 'Track a' },
      song('same-artist', 'A'),
      song('old'),
      b,
    ],
  })
  const pair = await pickSongs(catalog, 'metal', ['old'])
  expect(Object.values(pair).map(track => track.id).sort()).toEqual(['a', 'b'])
  const expected = { id: 'b', title: 'Track b', artist: 'Second', durationMs: 45000 }
  expect(Object.values(pair)).toContainEqual(expected)
})

test('Liked Songs ranks distinct artists and release eras and only calls the library once', async () => {
  const songs = [song('a', 'One', 1960), song('b', 'One', 2025), song('c', 'Two', 2022)]
  const { catalog, calls } = source({ liked: () => songs })
  const pair = await pickSongs(catalog, 'liked')
  expect(calls).toEqual([{ type: 'liked' }])
  expect(Object.values(pair).map(track => track.id).sort()).toEqual(['a', 'c'])
})

test('exhausting a small library recycles the oldest pair before repeating the last round', async () => {
  const recent = ['a', 'b', 'c', 'd']
  const { catalog } = source({ liked: () => recent.map(id => song(id)) })
  const pair = await pickSongs(catalog, 'liked', recent)
  expect(Object.values(pair).map(track => track.id).sort()).toEqual(['a', 'b'])
})

test('Full songs prefers similar durations within the selected opposing genres', async () => {
  const { catalog } = source({
    search: genre => genre === 'jazz'
      ? [song('a')] : [song('short', 'One', 2000, 60), song('b', 'Two', 2000, 186)],
  })
  const pair = await pickSongs(catalog, 'techno', [], true)
  expect(Object.values(pair).map(track => track.id).sort()).toEqual(['a', 'b'])
})

test('invalid sources, empty libraries and rate limits fail without retry loops', async () => {
  const { catalog, calls } = source({
    liked: () => [],
    search: () => { throw new GameError('Spotify is busy. Try again in a minute.') },
  })
  expect(isSource('constructor')).toBe(false)
  expect(isSource(['liked'])).toBe(false)
  await expect(pickSongs(catalog, 'liked')).rejects.toThrow('Genre mix')
  await expect(pickSongs(catalog, 'mix')).rejects.toThrow('busy')
  expect(calls).toHaveLength(3)
})
