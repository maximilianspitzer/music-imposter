import { test, expect } from 'bun:test'
import { Game } from '../src/server/game'
import type { Action } from '../src/shared'

const tracks = async () => ['A', 'B', 'C', 'D'].map(id => ({ id, title: 'Track ' + id, artist: 'Band' }))
const users = ['Jay', 'Kim', 'Ali', 'Kim', 'Flo'].map((name, i) => ({ name, id: 'private-' + i }))

async function lobby(size = 3) {
  const game = new Game()
  const send = (i: number, action: Action, now = 0) => game.act(users[i], action, tracks, now)
  const view = (i: number, now = 0) => game.view(users[i].id, now)!
  await send(0, { type: 'create' })
  const code = view(0).code
  for (let i = 1; i < size; i++) await send(i, { type: 'join', code })
  const ids = view(0).players.map(p => p.id)
  const ready = async () => {
    await send(0, { type: 'start' })
    for (let i = 0; i < size; i++) await send(i, { type: 'ready', number: view(i).number })
    return view(0).startAt! + 30_000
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

test('one distinct song, private identities, simultaneous clock only after all players are ready', async () => {
  const { send, view } = await lobby(5)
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
    await send(i, { type: 'ready', number: 1 }, 500)
    await send(i, { type: 'ready', number: 1 }, 550)
  }
  const start = view(0).startAt!
  for (let i = 0; i < 5; i++) {
    expect(view(i).startAt).toBe(start)
    expect(view(i, start + 29999).phase).toBe('listening')
    expect(view(i, start + 30000).phase).toBe('voting')
    expect(view(i, start + 30000).track).toBeUndefined()
  }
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
  game.sweep(26000)
  expect(view(0).phase).toBe('lobby')
  await send(0, { type: 'start' })
  await send(2, { type: 'failed', number: 2 })
  expect(view(0).phase).toBe('lobby')
  await send(0, { type: 'start' })
  view(1, 34000)
  view(2, 34000)
  game.sweep(36000)
  expect(view(1, 36000).host).toBe(true)
  expect(view(2, 36000).phase).toBe('lobby')
  game.sweep(74000)
  await expect(send(0, { type: 'join', code })).rejects.toThrow('not found')
})

test('a Worker restart preserves the round, votes and host identity until the room expires', async () => {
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
