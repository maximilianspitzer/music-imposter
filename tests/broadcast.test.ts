import { expect, test } from 'bun:test'
import { BroadcastManager, type AudioSink, type BroadcasterDaemon } from '../src/server/broadcast'
import { createMockDaemons } from '../src/server/mock-broadcast'
import { AUDIO_CHUNK_BYTES, type AudioControl, type Slot } from '../src/shared'

const track = (id: string) => ({ id, title: 'Track ' + id, artist: 'Band', durationMs: 180_000 })
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function startRound(manager: BroadcastManager, round: Parameters<BroadcastManager['prepare']>[0]) {
  await manager.prepare(round)
  await manager.begin()
  const startAt = Date.now() + 1200
  manager.activate(startAt)
  return startAt
}

test('broadcasts one synchronized stream per role and stops on demand', async () => {
  const daemons = createMockDaemons()
  const roles = new Map<string, 'common' | 'odd'>([['imposter', 'odd'], ['alice', 'common'], ['bob', 'common']])
  const manager = new BroadcastManager(daemons, id => roles.get(id))
  const controls = new Map<string, AudioControl[]>()
  const chunks = new Map<string, number[]>()
  const sink = (id: string): AudioSink => ({
    control(message) {
      const list = controls.get(id) ?? []
      list.push(message)
      controls.set(id, list)
    },
    pcm(seq) {
      const list = chunks.get(id) ?? []
      list.push(seq)
      chunks.set(id, list)
    },
  })
  manager.start()
  for (const id of roles.keys()) manager.joinSink(id, sink(id))

  const startAt = await startRound(manager, {
    code: 'ABCD', number: 1, test: false, common: track('A'), odd: track('B'),
    full: false, durationMs: 30_000,
  })
  await sleep(280)

  for (const id of roles.keys()) {
    expect(controls.get(id)?.[0]).toEqual({
      type: 'start', number: 1, startAt, durationMs: 30_000, full: false,
    })
    expect(chunks.get(id)?.[0]).toBe(0)
  }
  expect(chunks.get('imposter')!.length).toBeGreaterThan(0)
  expect(chunks.get('alice')!.length).toBeGreaterThan(0)

  await manager.stop()
  expect(controls.get('alice')?.at(-1)).toEqual({ type: 'stop', number: 1 })
  expect(manager.busy()).toBe(false)
})

test('a late subscriber resumes from the current chunk instead of replaying the whole round', async () => {
  const daemons = createMockDaemons()
  const manager = new BroadcastManager(daemons, () => 'common')
  const seen: number[] = []
  const controls: AudioControl[] = []
  manager.start()
  await manager.prepare({
    code: 'ABCD', number: 3, test: false, common: track('A'), odd: track('B'),
    full: false, durationMs: 30_000,
  })
  await manager.begin()
  const startAt = Date.now() - 500
  manager.activate(startAt)
  await sleep(150)
  manager.joinSink('late', { control: message => controls.push(message), pcm: seq => seen.push(seq) })
  await manager.stop()
  expect(controls[0]).toMatchObject({ type: 'start', number: 3, startAt })
  expect(seen[0]).toBeGreaterThan(0)
})

test('solo test rounds only need the Host broadcaster', async () => {
  const daemons = createMockDaemons()
  let cohostCued = false
  daemons.cohost.cue = async () => { cohostCued = true }
  daemons.cohost.status = async () => ({
    slot: 'cohost', name: 'Co-host', deviceName: 'Unpaired',
    installed: true, reachable: false, paired: false, ready: false,
  })
  const manager = new BroadcastManager(daemons, () => 'common')
  const chunks: number[] = []
  manager.start()
  manager.joinSink('solo', { control() {}, pcm: seq => chunks.push(seq) })
  expect((await manager.ready()).ok).toBe(false)
  expect((await manager.ready(['host'])).ok).toBe(true)
  await startRound(manager, {
    code: 'TEST', number: 1, test: true, common: track('A'), odd: track('B'),
    full: false, durationMs: 30_000,
  })
  await sleep(150)
  expect(cohostCued).toBe(false)
  expect(chunks.length).toBeGreaterThan(0)
  await manager.stop()
})

function burstDaemon(slot: Slot, name: string, chunks: number): BroadcasterDaemon {
  const handlers = new Set<(bytes: Uint8Array) => void>()
  const chunk = new Uint8Array(AUDIO_CHUNK_BYTES)
  return {
    slot, name,
    start() {}, close() {},
    async status() {
      return { slot, name, deviceName: name, installed: true, reachable: true, paired: true, ready: true, configured: true }
    },
    async searchGenre() { return [] },
    async likedTracks() { return [] },
    async cue() {},
    async cued() { return true },
    async resume() {
      for (let i = 0; i < chunks; i++) for (const handler of handlers) handler(chunk)
    },
    async pause() {},
    onPcm(handler) { handlers.add(handler) },
    onError() {},
  }
}

test('pacing holds back predecoded frames so clients keep only a small buffer', async () => {
  const daemons = { host: burstDaemon('host', 'Host', 300), cohost: burstDaemon('cohost', 'Co-host', 300) }
  const manager = new BroadcastManager(daemons, () => 'common')
  const controls: AudioControl[] = []
  const seen: number[] = []
  manager.start()
  manager.joinSink('listener', { control: msg => controls.push(msg), pcm: seq => seen.push(seq) })
  await manager.prepare({
    code: 'ABCD', number: 4, test: false, common: track('A'), odd: track('B'),
    full: false, durationMs: 30_000,
  })
  await manager.begin()
  manager.activate(Date.now() + 1200)
  // The daemon produced all 300 frames immediately, but only ~1.5 s is sent.
  expect(controls[0]).toMatchObject({ type: 'start', number: 4 })
  expect(seen).toEqual(seen.map((_, i) => i))
  const initial = seen.length
  expect(initial).toBeGreaterThan(0)
  expect(initial).toBeLessThan(8)
  await sleep(250)
  expect(seen.length).toBeGreaterThan(initial)
  expect(seen.length).toBeLessThan(12)
  await manager.stop()
})
