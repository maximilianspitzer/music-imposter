import { afterEach, expect, test } from 'bun:test'
import { activatePremium, disconnectPremium, getPremium, preparePremium } from '../src/client/premium'

const originalFetch = globalThis.fetch
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
afterEach(() => {
  disconnectPremium()
  globalThis.fetch = originalFetch
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
  else Reflect.deleteProperty(globalThis, 'window')
})

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

// Simulate Spotify Connect events and control requests. No real device or audio involved.
async function device(mode: 'normal' | 'fixed-volume' | 'free' = 'normal') {
  const events: string[] = []
  const requests: Request[] = []
  const handlers = new Map<string, (state?: unknown) => void>()
  const emit = (name: string, value?: unknown) => handlers.get(name)?.(value)
  let tokens = 0
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input === '/api/spotify/token' && init?.method === 'POST') {
      return Response.json({ accessToken: 'test-' + ++tokens })
    }
    requests.push(new Request(input, init))
    return new Response(null, { status: mode === 'fixed-volume' && requests.length === 1 ? 401 : 204 })
  }, { preconnect: fetch.preconnect })
  let volume = mode === 'fixed-volume' ? 1 : 0.6
  let state = { paused: true, position: 0, duration: 100000, track_window: { current_track: { uri: '' } } }
  function change(track: string, paused = false, position = 0) {
    state = { ...state, paused, position, track_window: { current_track: { uri: 'spotify:track:' + track } } }
    emit('player_state_changed', state)
  }
  class Player {
    constructor(private options: ConstructorParameters<NonNullable<Window['Spotify']>['Player']>[0]) {}
    addListener(event: string, handler: (state?: unknown) => void) { handlers.set(event, handler) }
    async connect() {
      this.options.getOAuthToken(() => {
        events.push(this.options.enableMediaSession ? 'artwork' : 'connected')
        if (mode === 'free') emit('account_error')
        else emit('ready', { device_id: 'our device' })
      })
      return true
    }
    disconnect() { events.push('disconnected') }
    async activateElement() { events.push('activate') }
    async getCurrentState() { return state }
    async getVolume() { return volume }
    async setVolume(value: number) { if (mode !== 'fixed-volume') volume = value }
    async pause() { events.push('pause') }
    async seek(position: number) { events.push('seek ' + position) }
    async resume() { events.push('resume') }
  }
  Object.assign(globalThis, { window: Object.assign(new EventTarget(), { Spotify: { Player } }) })
  preparePremium()
  preparePremium()
  const player = await getPremium()
  const callbacks = {
    ready: () => events.push('ready'), blocked: () => events.push('blocked'),
    failed: () => events.push('failed'), playing: () => events.push('playing'),
  }
  return { player, callbacks, events, emit, change, requests, volume: () => volume }
}

test('Premium starts once on the clock, corrects drift and ignores late events', async () => {
  const { player, callbacks, events, change, requests, volume } = await device()
  activatePremium()
  expect(events).toEqual(['connected', 'activate'])
  expect(requests).toHaveLength(0)
  player!.cue('alpha', 12000, callbacks)
  await tick()
  expect(volume()).toBe(0.6)
  expect(requests).toHaveLength(0)
  expect(events.at(-1)).toBe('ready')
  player!.play(callbacks)
  expect(requests).toHaveLength(1)
  expect(requests[0].method).toBe('PUT')
  expect(requests[0].url).toBe('https://api.spotify.com/v1/me/player/play?device_id=our%20device')
  expect(await requests[0].json()).toEqual({ uris: ['spotify:track:alpha'], position_ms: 12000 })
  change('alpha', false, 12000)
  await new Promise(resolve => setTimeout(resolve, 350))
  expect(events.slice(2)).toEqual(['ready'])
  change('alpha', false, 12150)
  await new Promise(resolve => setTimeout(resolve, 350))
  player!.sync(12500)
  await tick()
  expect(events.at(-1)).toBe('playing')
  player!.sync(13900)
  await tick()
  expect(events.at(-1)).toBe('seek 13900')
  change('auto-next')
  expect(events.at(-1)).toBe('pause')
  player!.stop()
  change('alpha')
  expect(events.at(-1)).toBe('pause')
  expect(events.filter(e => e === 'playing')).toHaveLength(1)
  expect(events).not.toContain('failed')
})

test('fixed-volume devices wait until the clock, recover expired authorization and allow a tap to resume', async () => {
  const { player, callbacks, events, change, requests } = await device('fixed-volume')
  player!.cue('beta', 0, callbacks)
  await tick()
  expect(events).toEqual(['connected', 'ready'])
  expect(requests).toHaveLength(0)
  player!.play(callbacks)
  await tick()
  expect(requests.map(r => r.headers.get('authorization'))).toEqual(['Bearer test-1', 'Bearer test-2'])
  change('beta', true)
  await new Promise(resolve => setTimeout(resolve, 1400))
  expect(events.slice(-2)).toEqual(['resume', 'blocked'])
  player!.retry()
  expect(events.slice(-2)).toEqual(['activate', 'resume'])
  change('beta')
  change('beta', false, 300)
  await new Promise(resolve => setTimeout(resolve, 350))
  expect(events.at(-1)).toBe('playing')
  disconnectPremium()
  expect(events.slice(-2)).toEqual(['pause', 'disconnected'])
})

test('a blocked start can retry and stopped playback cannot report progress', async () => {
  const { player, callbacks, events, change, emit } = await device()
  player!.cue('gamma', 0, callbacks)
  await tick()
  player!.play(callbacks)
  change('gamma', true)
  emit('autoplay_failed')
  expect(events.at(-1)).toBe('blocked')
  player!.retry()
  expect(events.slice(-2)).toEqual(['activate', 'resume'])
  change('gamma')
  player!.stop()
  await tick()
  expect(events).toContain('ready')
  expect(events).not.toContain('playing')
})

test('an ineligible Spotify account releases the device and cannot start playback', async () => {
  const { player, events, requests } = await device('free')
  expect(player).toBeNull()
  expect(events).toEqual(['connected', 'disconnected'])
  expect(requests).toHaveLength(0)
})

test('persistent 404 transfers once and never falls back to another Spotify device', async () => {
  const { player, callbacks } = await device()
  const calls: string[] = []
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    calls.push(url.pathname + url.search)
    return new Response(null, { status: url.pathname.endsWith('/play') ? 404 : 204 })
  }, { preconnect: fetch.preconnect })
  player!.cue('alpha', 12000, callbacks)
  const error = await new Promise<string>(failed => player!.play({ ...callbacks, failed }))
  expect(error).toBe('play-404')
  const target = '/v1/me/player/play?device_id=our%20device'
  expect(calls).toEqual([target, '/v1/me/player', target])
})
