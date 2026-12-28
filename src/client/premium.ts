import { playbackReasons } from '../shared'

type Errors = { blocked(): void; failed(reason: string, detail?: string): void }
type CueEvents = Errors & { ready(): void; trace?(event: string): void }
type PlayEvents = Errors & { playing(): void }

export interface Premium {
  cue(trackId: string, positionMs: number, events: CueEvents): void
  play(events: PlayEvents): void
  retry(): void
  hold(): void
  sync(positionMs: number): void
  stop(): void
}

type State = {
  paused: boolean
  position: number
  duration?: number
  track_window: { current_track: { uri: string } }
}
interface Player {
  addListener(name: 'playback_error', fn: (error: { message?: string }) => void): void
  addListener(name: 'ready', fn: (value: { device_id: string }) => void): void
  addListener(name: 'player_state_changed', fn: (state: State | null) => void): void
  addListener(name: string, fn: () => void): void
  connect(): Promise<boolean>
  disconnect(): void
  activateElement(): Promise<void>
  getCurrentState(): Promise<State | null>
  pause(): Promise<void>
  resume(): Promise<void>
  seek(position: number): Promise<void>
}

declare global {
  interface Window {
    Spotify?: { Player: new (options: {
      name: string
      enableMediaSession: boolean
      getOAuthToken: (callback: (token: string) => void) => void
    }) => Player }
    onSpotifyWebPlaybackSDKReady?: () => void
  }
}

async function token() {
  const response = await fetch('/api/spotify/token', {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(4500),
  })
  if (!response.ok) throw Error()
  const { accessToken } = await response.json()
  if (!accessToken) throw Error()
  return accessToken as string
}

type Round = {
  uri: string
  position: number
  cue: CueEvents
  play?: PlayEvents
  stage: 'parking' | 'ready' | 'starting' | 'playing'
  loaded: boolean
  probe?: ReturnType<typeof setTimeout>
  attemptedResume: boolean
}

// Keep one browser device across rounds so the Join gesture can unlock later playback.
export type Connection = 'connecting' | 'ready' | 'free' | 'unavailable'
function connect(update?: (status: Connection) => void) {
  let player: Player | undefined
  let script: HTMLScriptElement | undefined
  let closed = false
  let device = ''
  let accessToken = ''
  let round: Round | undefined
  let pending: AbortController | undefined
  let blockedTimer: ReturnType<typeof setTimeout> | undefined
  let finish!: () => void
  const ready = new Promise<void>(resolve => { finish = resolve })

  function activate() {
    player?.activateElement().catch(() => {})
  }
  function pause() {
    player?.pause().catch(close)
  }
  function stop() {
    if (!round) return
    clearTimeout(round.probe)
    round = undefined
    pending?.abort()
    clearTimeout(blockedTimer)
    pause()
  }
  function fail(current = round, reason = 'device', detail?: string) {
    if (!current || current !== round) return
    stop()
    const events = current.play ?? current.cue
    events.failed(reason, detail)
  }
  function blocked() {
    clearTimeout(blockedTimer)
    if (!round || round.stage === 'ready' || round.stage === 'parking') return
    if (round.stage === 'playing') round.stage = 'starting'
    const events = round.play ?? round.cue
    events.blocked()
  }
  function close() {
    if (closed) return
    closed = true
    if (update) update('unavailable')
    device = accessToken = ''
    script?.remove()
    if (window.onSpotifyWebPlaybackSDKReady === initialize) delete window.onSpotifyWebPlaybackSDKReady
    window.removeEventListener('pagehide', stop)
    fail()
    player?.disconnect()
    player = undefined
    finish()
  }

  async function start(current: Round) {
    if (!device || closed) return fail(current)
    pending?.abort()
    pending = new AbortController()
    const { signal } = pending
    // Omitting device_id would start music on whichever Spotify device was last active.
    const target = device
    const endpoint = 'https://api.spotify.com/v1/me/player'
    const url = endpoint + '/play?device_id=' + encodeURIComponent(target)
    let transferred = false
    let refreshed = false
    try {
      while (!signal.aborted) {
        if (device !== target) return fail(current)
        const value = accessToken || await token().catch(() => '')
        if (!value) return fail(current, 'token')
        if (signal.aborted) return
        accessToken = value
        const response = await fetch(url, {
          method: 'PUT', signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
          headers: { Authorization: 'Bearer ' + value, 'Content-Type': 'application/json' },
          body: JSON.stringify({ uris: [current.uri], position_ms: current.position }),
        })
        if (signal.aborted) return
        current.cue.trace?.('http-' + response.status)
        if (response.ok) return
        if (response.status === 401 && !refreshed) {
          refreshed = true
          accessToken = ''
          continue
        }
        // Connect can report SDK readiness before this device is addressable.
        // Transfer once, then retry only on this browser, never the default player.
        if (response.status === 404 && !transferred && device === target) {
          transferred = true
          const transfer = await fetch(endpoint, {
            method: 'PUT', signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
            headers: { Authorization: 'Bearer ' + value, 'Content-Type': 'application/json' },
            body: JSON.stringify({ device_ids: [target], play: false }),
          })
          if (signal.aborted) return
          current.cue.trace?.('transfer-' + transfer.status)
          if (!transfer.ok) return fail(current, 'transfer-' + transfer.status)
          // Spotify does not guarantee ordering across player commands.
          await new Promise(resolve => setTimeout(resolve, 600))
          continue
        }
        const body = await response.json().catch(() => null)
        if (signal.aborted) return
        if (playbackReasons.has(body?.error?.reason)) current.cue.trace?.(body.error.reason)
        return fail(current, 'play-' + response.status)
      }
    } catch {
      if (!signal.aborted) fail(current, 'play-network')
    }
  }

  // An unpaused event can precede a decoder failure. Wait for the SDK clock
  // to advance on the assigned track before releasing the room timer.
  function verify(current: Round, initial: number) {
    if (current.probe) return
    current.probe = setTimeout(async () => {
      const state = await player?.getCurrentState().catch(() => null)
      current.probe = undefined
      if (round !== current || current.stage !== 'starting') return
      if (!state || state.paused || state.track_window.current_track.uri !== current.uri ||
          state.position < initial + 100) return verify(current, initial)
      clearTimeout(blockedTimer)
      current.stage = 'playing'
      current.cue.trace?.('advancing')
      current.play!.playing()
    }, 300)
  }

  function changed(state: State | null) {
    if (closed) return
    if (!state || !round || state.track_window.current_track.uri !== round.uri) {
      if (round) round.loaded = false
      if (state && !state.paused) {
        round?.cue.trace?.('mismatch')
        pause()
      }
      return
    }
    if (round.stage === 'ready') {
      if (!state.paused) pause()
      return
    }
    round.loaded = true
    if (round.stage !== 'starting') return
    clearTimeout(blockedTimer)
    if (state.paused) {
      round.cue.trace?.('paused')
      // A transfer can land paused on iOS even after a successful Join gesture.
      const current = round
      blockedTimer = setTimeout(() => {
        if (round !== current) return
        if (current.attemptedResume) return blocked()
        current.attemptedResume = true
        blockedTimer = setTimeout(blocked, 900)
        resume(current)
      }, 350)
    } else verify(round, state.position)
  }

  function resume(current: Round) {
    if (!current.loaded || !player) return void start(current)
    current.cue.trace?.('resume')
    player.resume().catch(() => { if (round === current) blocked() })
  }

  const controls: Premium = {
    cue(trackId, position, cue) {
      stop()
      round = { uri: 'spotify:track:' + trackId, position, cue, stage: 'ready', loaded: false, attemptedResume: false }
      cue.ready()
    },
    play(events) {
      if (!round || round.stage !== 'ready' || !player) return events.failed('device')
      const current = round
      current.play = events
      current.stage = 'starting'
      void start(current)
    },
    retry() {
      if (!round || (round.stage !== 'starting')) return
      clearTimeout(blockedTimer)
      activate()
      resume(round)
    },
    hold() {
      if (!round || round.stage !== 'playing') return
      round.play = undefined
      const current = round
      current.stage = 'parking'
      player!.pause().then(() => {
        if (round !== current) return
        current.stage = 'ready'
        current.loaded = current.attemptedResume = false
        current.cue.ready()
      }).catch(() => fail(current, 'park'))
    },
    sync(position) {
      if (!round || !player || round.stage !== 'playing') return
      const current = round
      const local = player
      local.getCurrentState().then(state => {
        if (round !== current || !state || state.paused || state.track_window.current_track.uri !== current.uri) return
        if (state.duration && position >= state.duration) return
        if (Math.abs(state.position - position) > 500) return local.seek(Math.round(position))
      }).catch(() => {})
    },
    stop,
  }

  function initialize() {
    if (closed || player) return
    if (!window.Spotify) return close()
    try {
      player = new window.Spotify.Player({
        name: 'Music Imposter', enableMediaSession: false,
        getOAuthToken: callback => {
          token().then(value => {
            if (!closed) callback(accessToken = value)
          }).catch(() => { fail(round, 'token'); close() })
        },
      })
      player.addListener('ready', ({ device_id }) => {
        if (closed) return
        device = device_id
        update?.('ready')
        finish()
      })
      player.addListener('not_ready', () => { device = ''; update?.('unavailable'); fail() })
      player.addListener('account_error', () => {
        fail(round, 'account_error')
        update?.('free')
        update = undefined
        close()
      })
      for (const error of ['initialization_error', 'authentication_error']) {
        player.addListener(error, () => { fail(round, error); close() })
      }
      player.addListener('playback_error', ({ message = '' } = {}) => {
        if (!round || round.stage === 'ready') return
        const category = /license|fairplay|widevine|drm|encrypted/i.test(message) ? 'drm'
          : /network|fetch|connection/i.test(message) ? 'network'
          : /autoplay|notallowed|gesture/i.test(message) ? 'autoplay'
          : /decode|codec/i.test(message) ? 'decode'
          : /abort|interrupt/i.test(message) ? 'aborted'
          : /unavailable|not playable|restricted/i.test(message) ? 'track' : 'other'
        round.cue.trace?.('sdk-' + category)
        fail(round, 'playback', message.slice(0, 300))
      })
      player.addListener('autoplay_failed', blocked)
      player.addListener('player_state_changed', changed)
      player.connect().then(ok => { if (!ok) close() }).catch(close)
    } catch { close() }
  }

  window.addEventListener('pagehide', stop)
  if (window.Spotify) initialize()
  else {
    window.onSpotifyWebPlaybackSDKReady = initialize
    script = document.createElement('script')
    script.src = 'https://sdk.scdn.co/spotify-player.js'
    script.onerror = close
    document.head.append(script)
  }
  return {
    activate, disconnect() { update = undefined; stop(); close() },
    async get() {
      const timeout = setTimeout(finish, 10000)
      await ready
      clearTimeout(timeout)
      return device ? controls : null
    },
  }
}

let session: ReturnType<typeof connect> | undefined
export function preparePremium(update?: (status: Connection) => void) {
  session ??= connect(update)
}
export function activatePremium() { session?.activate() }
export function disconnectPremium() {
  session?.disconnect()
  session = undefined
}
export async function getPremium(): Promise<Premium | null> {
  // A refresh in the middle of a round mounts the listening view before
  // its parent's layout effect registers the device status listener.
  await Promise.resolve()
  return session?.get() ?? null
}
