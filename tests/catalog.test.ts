import { afterEach, expect, test } from 'bun:test'
import { isSource } from '../src/genres'
import { pickSongs } from '../src/server/catalog'

const original = globalThis.fetch
afterEach(() => { globalThis.fetch = original })

function spotify(respond: (url: URL) => unknown) {
  const calls: Request[] = []
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    calls.push(request)
    const response = respond(new URL(request.url))
    return response instanceof Response ? response : Response.json(response)
  }, { preconnect: original.preconnect })
  return calls
}

function song(id: string, artist = id, year = 2020, seconds = 180) {
  return {
    id, name: 'Track ' + id, artists: [{ name: artist }],
    album: { release_date: year + '-01-01' }, duration_ms: seconds * 1000,
  }
}

test('Genre mix only needs two track searches and no Liked Songs', async () => {
  const calls = spotify(url => ({ tracks: { items: [song(url.searchParams.get('q')!.slice(6))] } }))
  const { common, odd } = await pickSongs('host', 'mix')
  expect(calls).toHaveLength(2)
  expect(common.id).not.toBe(odd.id)
  for (const request of calls) {
    const url = new URL(request.url)
    expect(request.headers.get('authorization')).toBe('Bearer host')
    expect(url.pathname).toBe('/v1/search')
    expect(url.searchParams.get('type')).toBe('track')
    expect(url.searchParams.get('q')).toMatch(/^genre:[a-z]+$/)
    expect(url.searchParams.get('limit')).toBe('10')
  }
})

test('named pairs exclude duplicates, shared artists, recent tracks and short or unavailable songs', async () => {
  const a = { ...song('a'), external_ids: { isrc: 'recording' } }
  const b = song('b', 'Second', 2000, 45)
  spotify(url => ({ tracks: { items: url.searchParams.get('q') === 'genre:classical' ? [a] : [
    null, { ...song('banned'), restrictions: { reason: 'market' } }, { ...song('offline'), is_playable: false },
    { ...song('local'), is_local: true }, song('short', 'Short', 2000, 44),
    { ...song('other-id'), external_ids: { isrc: 'RECORDING' } }, { ...song('copy'), name: 'Track A - Live' },
    song('same-artist', 'A'), song('old'), b,
  ] } }))
  const pair = await pickSongs('host', 'metal', ['old'])
  expect(Object.values(pair).map(track => track.id).sort()).toEqual(['a', 'b'])
  const expected = { id: 'b', title: 'Track b', artist: 'Second', durationMs: 45000 }
  expect(Object.values(pair)).toContainEqual(expected)
})

test('Liked Songs ranks distinct artists and release eras and only calls the library once', async () => {
  const songs = [song('a', 'One', 1960), song('b', 'One', 2025), song('c', 'Two', 2022)]
  const calls = spotify(() => ({ items: songs.map(track => ({ track })) }))
  const pair = await pickSongs('host', 'liked')
  expect(calls.map(request => request.url)).toEqual(['https://api.spotify.com/v1/me/tracks?limit=50'])
  expect(Object.values(pair).map(track => track.id).sort()).toEqual(['a', 'c'])
})

test('exhausting a small library recycles the oldest pair before repeating the last round', async () => {
  const recent = ['a', 'b', 'c', 'd']
  spotify(() => ({ items: recent.map(id => ({ track: song(id) })) }))
  const pair = await pickSongs('host', 'liked', recent)
  expect(Object.values(pair).map(track => track.id).sort()).toEqual(['a', 'b'])
})

test('Full songs prefers similar durations within the selected opposing genres', async () => {
  spotify(url => ({ tracks: { items: url.searchParams.get('q') === 'genre:jazz'
    ? [song('a')] : [song('short', 'One', 2000, 60), song('b', 'Two', 2000, 186)] } }))
  const pair = await pickSongs('host', 'techno', [], true)
  expect(Object.values(pair).map(track => track.id).sort()).toEqual(['a', 'b'])
})

test('invalid sources, empty libraries and rate limits fail without retry loops', async () => {
  const calls = spotify(url => url.pathname === '/v1/search' ? new Response(null, { status: 429 }) : { items: [] })
  expect(isSource('constructor')).toBe(false)
  expect(isSource(['liked'])).toBe(false)
  await expect(pickSongs('host', 'liked')).rejects.toThrow('Genre mix')
  await expect(pickSongs('host', 'mix')).rejects.toThrow('busy')
  expect(calls).toHaveLength(3)
})
