import { test, expect } from 'bun:test'
import { Game } from '../src/server/game'
import type { Action } from '../src/shared'

const tracks = async (_source: string, recent: string[]) => {
  const song = (id: string, durationMs: number) => ({ id, title: 'Track ' + id, artist: 'Band', durationMs })
  const [a, b] = ['A', 'B', 'C', 'D'].filter(id => !recent.includes(id))
  return { common: song(a, 180000), odd: song(b, 185000) }
}
const users = ['Jay', 'Kim', 'Ali', 'Kim', 'Flo'].map((name, i) => ({ name, id: 'private-' + i }))

async function lobby(size = 3) {
  const game = new Game()
  const send = (i: number, action: Action, now = 0) => game.act(users[i], action, tracks, now)
  const view = (i: number, now = 0) => game.view(users[i].id, now)!
  await send(0, { type: 'create' })
  const code = view(0).code
  for (let i = 1; i < size; i++) await send(i, { type: 'join', code })
  const ids = view(0).players.map(p => p.id)
  const ready = async (full = false) => {
    await send(0, { type: 'start', full })
    const number = view(0).number
    for (let i = 0; i < size; i++) await send(i, { type: 'ready', number })
    const startAt = 1000
    expect(game.beginBroadcast(code, number, startAt, 0)).toBe(true)
    return startAt + view(0).durationMs!
  }
  return { game, send, view, code, ids, ready }
}

test('membership, room isolation, host authority and name collisions', async () => {
  const { send, view, code } = await lobby(2)
  await expect(send(0, { type: 'start' })).rejects.toThrow('three')
  await expect(send(1, { type: 'join', code })).rejects.toThrow('Leave')
  await expect(send(2, { type: 'join', code: '????' })).rejects.toThrow('not found')
  await send(2, { type: 'create' })
  await send(3, { type: 'join', code })
  expect(view(2).players).toHaveLength(1)
  expect(view(0).players.map(p => p.name)).toEqual(['Jay', 'Kim', 'Kim 2'])
  await expect(send(1, { type: 'start' })).rejects.toThrow('host')
  await send(0, { type: 'start' })
  await expect(send(4, { type: 'join', code })).rejects.toThrow('progress')
  await expect(send(0, { type: 'start' })).rejects.toThrow('already')
})

test('one distinct song, private identities, and a shared clock only after all players are ready', async () => {
  const { game, send, view, code } = await lobby(5)
  await send(0, { type: 'start' })
  const assigned = users.map((_, i) => view(i).track!.id)
  const counts = [...new Set(assigned)].map(id => assigned.filter(t => t === id).length)
  expect(counts.sort()).toEqual([1, 4])
  for (let i = 0; i < 5; i++) {
    const snapshot = JSON.stringify(view(i))
    expect(snapshot).not.toContain('private-')
    expect(snapshot).not.toContain('imposter')
    expect(snapshot).not.toContain('Track ' + assigned.find(t => t !== assigned[i]))
    expect(view(i).phase).toBe('loading')
    expect(view(i).startAt).toBeUndefined()
    await send(i, { type: 'ready', number: 1 }, 500)
    if (i < 4) expect(game.beginBroadcast(code, 1, 9000, 550)).toBe(false)
  }
  expect(game.beginBroadcast(code, 1, 9000, 600)).toBe(true)
  for (let i = 0; i < 5; i++) {
    expect(view(i).startAt).toBe(9000)
    expect(view(i, 38999).phase).toBe('listening')
    expect(view(i, 39000).phase).toBe('voting')
    expect(view(i, 39000).track).toBeUndefined()
  }
  const imposterIndex = assigned.findIndex((id, i) => assigned.filter(t => t === id).length === 1)
  const imposterId = view(imposterIndex).me
  for (let i = 0; i < 5; i++) {
    expect(game.roleFor(users[i].id, code, 1)).toBe(i === imposterIndex ? 'odd' : 'common')
  }
  expect(game.roleFor('stranger', code, 1)).toBeUndefined()
  expect(imposterId).toBeTruthy()
})

test('private ballots lock, ties favor the imposter, next round is fresh', async () => {
  const { send, view, ids, ready } = await lobby()
  const end = await ready()
  const vote = (i: number, target: string, now = end) => send(i, { type: 'vote', number: 1, target }, now)
  await expect(vote(0, ids[1], end - 1)).rejects.toThrow('started')
  await expect(vote(0, ids[0])).rejects.toThrow('another')
  await expect(vote(0, 'stranger')).rejects.toThrow('another')
  await vote(0, ids[1])
  await expect(vote(0, ids[2])).rejects.toThrow('already')
  expect(view(0, end).myVote).toBe(ids[1])
  expect(view(1, end).myVote).toBeUndefined()
  await vote(1, ids[2])
  expect(view(2, end).result).toBeUndefined()
  await vote(2, ids[0])
  const result = view(0, end).result!
  expect(result.caught).toBe(false)
  expect(Object.values(result.counts)).toEqual([1, 1, 1])
  await send(0, { type: 'start' }, end + 1)
  expect(view(0).number).toBe(2)
  expect(view(0).result).toBeUndefined()
  await expect(vote(1, ids[2])).rejects.toThrow('changed')
  expect([result.odd.id, result.common.id]).not.toContain(view(0).track!.id)
})

test('load failures, stale players and empty rooms recover', async () => {
  const { game, send, view, code } = await lobby()
  await send(0, { type: 'start' })
  for (let i = 0; i < 3; i++) view(i, 30000)
  game.sweep(46000)
  expect(view(0).phase).toBe('lobby')
  await send(0, { type: 'start' })
  await expect(send(2, { type: 'cancel', number: 2 })).resolves.toBeUndefined()
  expect(view(0).phase).toBe('lobby')
  expect(view(0).message).toContain('stopped the round')
  await send(0, { type: 'start' })
  view(1, 34000)
  view(2, 34000)
  game.sweep(36000)
  expect(view(1, 36000).host).toBe(true)
  expect(view(2, 36000).phase).toBe('lobby')
  game.sweep(74000)
  await expect(send(0, { type: 'join', code })).rejects.toThrow('not found')
})

test('broadcast failures cancel the round with a message', async () => {
  const { game, send, view, code } = await lobby()
  await send(0, { type: 'start' })
  for (let i = 0; i < 3; i++) await send(i, { type: 'ready', number: 1 })
  expect(game.failBroadcast(code, 1, 'Spotify couldn’t start the round.')).toBe(true)
  expect(view(0).phase).toBe('lobby')
  expect(view(0).message).toBe('Spotify couldn’t start the round.')
  expect(game.failBroadcast(code, 1, 'stale')).toBe(false)
})

test('state survives a restart mid-round until the room expires', async () => {
  const { game, view, ids, ready } = await lobby()
  const end = await ready()
  const tracksBefore = ids.map((_, i) => view(i, end - 1).track)
  const restored = new Game(structuredClone(game.snapshot()))
  for (const [i, id] of ids.entries()) {
    const current = restored.view(users[i].id, end - 1)!
    expect(current.host).toBe(i === 0)
    expect(current.me).toBe(id)
    expect(current.track).toEqual(tracksBefore[i])
    expect(current.startAt).toBe(end - 30_000)
  }
  await restored.act(users[0], { type: 'vote', number: 1, target: ids[1] }, tracks, end)
  const voting = new Game(structuredClone(restored.snapshot()))
  expect(voting.view(users[0].id, end)?.myVote).toBe(ids[1])
  expect(voting.view(users[1].id, end)?.votes).toBe(1)
  voting.sweep(end + 36_000)
  expect(voting.snapshot()).toBeUndefined()
})

test('full songs share the longer deadline, and only the host can move to voting early', async () => {
  const { ready, view, send } = await lobby(4)
  const end = await ready(true)
  for (let i = 0; i < 4; i++) {
    expect(view(i).durationMs).toBe(185000)
    expect(view(i, end - 1).phase).toBe('listening')
    expect(view(i, end).phase).toBe('voting')
  }
  await expect(send(1, { type: 'end', number: 1 }, 50000)).rejects.toThrow('host')
  await send(0, { type: 'end', number: 1 }, 50000)
  expect(view(3, 50001).phase).toBe('voting')
})

test('the lobby needs no library and only the host chooses a source', async () => {
  const { game, send, view } = await lobby(4)
  await expect(send(1, { type: 'start', source: 'liked' })).rejects.toThrow('host')
  await expect(send(0, { type: 'start', source: 'invalid' } as unknown as Action)).rejects.toThrow('source')
  await game.act(users[0], { type: 'start', source: 'metal', full: true }, async (source, recent, full) => {
    expect(source).toBe('metal')
    expect(full).toBe(true)
    return tracks(source, recent)
  })
  expect(view(1).track).not.toHaveProperty('title')
  await send(2, { type: 'cancel', number: 1 })
  expect(view(0).message).toContain('stopped the round')
})

test('solo playback uses the round clock, rejects joins and skips voting', async () => {
  const game = new Game()
  const send = (action: Action, now = 0) => game.act(users[0], action, tracks, now)
  await send({ type: 'test' })
  const room = game.view(users[0].id, 0)!
  expect(room.phase).toBe('loading')
  expect(room.track).toBeDefined()
  expect(room.durationMs).toBe(30000)
  await expect(game.act(users[1], { type: 'join', code: room.code }, tracks, 0)).rejects.toThrow('not found')
  await expect(send({ type: 'start' })).rejects.toThrow('three')
  expect(game.roleFor(users[0].id, room.code, 1)).toBe('common')
  await send({ type: 'ready', number: 1 })
  expect(game.beginBroadcast(room.code, 1, 1000, 0)).toBe(true)
  expect(game.view(users[0].id, 30999)?.phase).toBe('listening')
  expect(game.view(users[0].id, 31000)).toBeUndefined()
  expect(game.snapshot()).toBeUndefined()
  await send({ type: 'test' })
  await send({ type: 'cancel', number: 1 })
  expect(game.snapshot()).toBeUndefined()
  await send({ type: 'create' })
  await expect(send({ type: 'test' })).rejects.toThrow('Leave')
})
