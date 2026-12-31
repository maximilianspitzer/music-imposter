import {
  AUDIO_CHUNK_BYTES, AUDIO_CHUNK_MS, CLIP_MS,
  type AudioControl, type BroadcastStatusView, type Role, type Slot, type Track,
} from '../shared'
import type { CatalogTrack } from './catalog'
import { GameError } from './game'

export type BroadcasterStatus = BroadcastStatusView

export type BroadcasterDaemon = {
  readonly slot: Slot
  readonly name: string
  start(): void
  close(): void
  status(): Promise<BroadcasterStatus>
  searchGenre(genre: string, offset: number): Promise<CatalogTrack[]>
  likedTracks(): Promise<CatalogTrack[]>
  /** Load the track at a position without playing it yet. */
  cue(trackId: string, positionMs: number): Promise<void>
  /** True once the paused track is loaded at the requested position. */
  cued(trackId: string, positionMs: number): Promise<boolean>
  /** Start producing PCM for the cued track. */
  resume(): Promise<void>
  pause(): Promise<void>
  onPcm(handler: (bytes: Uint8Array) => void): void
  onError(handler: (message: string) => void): void
}

export type AudioSink = {
  control(message: AudioControl): void
  pcm(seq: number, bytes: Uint8Array): void
}

export type RoundBroadcast = {
  code: string
  number: number
  test: boolean
  common: Track
  odd: Track
  full: boolean
  durationMs: number
}

type SlotBuffer = { chunks: Uint8Array[]; remainder: Uint8Array }
type Current = RoundBroadcast & {
  state: 'preparing' | 'prepared' | 'starting' | 'playing'
  startAt?: number
  maxChunks: number
}
type Cursor = { code: string; number: number; nextSeq: number }

const SLOTS: Slot[] = ['host', 'cohost']
const DRAIN_MS = 450
// While preparing, let the track load while players are still getting ready.
const PREPARE_TIMEOUT_MS = Number(process.env.BROADCAST_PREPARE_TIMEOUT_MS) || 25_000
const START_TIMEOUT_MS = Number(process.env.BROADCAST_START_TIMEOUT_MS) || 30_000
// Stream frames to browsers about 1.5 s ahead of their playback time. This
// keeps clients small even when go-librespot has already decoded a full song.
const SEND_AHEAD_MS = 1500
const PUMP_MS = 50
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const freshBuffer = (): SlotBuffer => ({ chunks: [], remainder: new Uint8Array() })

export const slotForRole = (role: Role): Slot => role === 'odd' ? 'cohost' : 'host'

export function broadcasterProblem(status: BroadcasterStatus): string {
  if (!status.installed) return `${status.name} Spotify broadcaster isn’t installed on the server.`
  if (status.pairing) return `Pair the ${status.name} Spotify account at /pair.`
  if (!status.reachable) return `${status.name} broadcaster is starting.`
  if (!status.paired) {
    return status.configured
      ? `${status.name} broadcaster is still connecting to Spotify.`
      : `Pair the ${status.name} Spotify account at /pair.`
  }
  if (!status.ready) return `${status.name} broadcaster is still connecting.`
  return `${status.name} broadcaster isn’t ready.`
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

/**
 * Owns the two local Spotify broadcaster daemons and turns their raw PCM pipes
 * into preloaded, synchronized, role-routed WebSocket frames.
 */
export class BroadcastManager {
  private daemons: Record<Slot, BroadcasterDaemon>
  private resolveRole: (playerId: string, code: string, number: number) => Role | undefined
  private slots: Record<Slot, SlotBuffer> = { host: freshBuffer(), cohost: freshBuffer() }
  private current?: Current
  private activeSlots: Slot[] = SLOTS
  private first?: { resolve: () => void; reject: (error: Error) => void }
  private abortPrepare?: (error: Error) => void
  private sinks = new Map<string, Set<AudioSink>>()
  private cursors = new WeakMap<AudioSink, Cursor>()
  private drainUntil = 0
  private pumpTimer?: ReturnType<typeof setInterval>
  private errorHandler?: (info: RoundBroadcast, detail: string) => void

  constructor(
    daemons: Record<Slot, BroadcasterDaemon>,
    resolveRole: (playerId: string, code: string, number: number) => Role | undefined,
  ) {
    this.daemons = daemons
    this.resolveRole = resolveRole
    for (const slot of SLOTS) {
      daemons[slot].onPcm(bytes => this.onPcm(slot, bytes))
      daemons[slot].onError(message => this.onDaemonError(slot, message))
    }
  }

  setErrorHandler(handler: (info: RoundBroadcast, detail: string) => void) {
    this.errorHandler = handler
  }

  start() {
    for (const slot of SLOTS) this.daemons[slot].start()
  }

  close() {
    for (const slot of SLOTS) this.daemons[slot].close()
  }

  busy(): boolean {
    return !!this.current
  }

  async status(): Promise<Record<Slot, BroadcasterStatus>> {
    const [host, cohost] = await Promise.all(SLOTS.map(slot => this.daemons[slot].status()))
    return { host, cohost }
  }

  async ready(slots: Slot[] = SLOTS): Promise<{ ok: true } | { ok: false; message: string }> {
    const status = await this.status()
    for (const slot of slots) {
      if (!status[slot].ready) return { ok: false, message: broadcasterProblem(status[slot]) }
    }
    return { ok: true }
  }

  searchGenre(genre: string, offset: number): Promise<CatalogTrack[]> {
    return this.daemons.host.searchGenre(genre, offset)
  }

  likedTracks(): Promise<CatalogTrack[]> {
    return this.daemons.host.likedTracks()
  }

  joinSink(playerId: string, sink: AudioSink) {
    let set = this.sinks.get(playerId)
    if (!set) {
      set = new Set()
      this.sinks.set(playerId, set)
    }
    set.add(sink)
    const current = this.current
    if (!current || current.state !== 'playing' || !current.startAt) return
    if (Date.now() >= current.startAt + current.durationMs) return
    const role = this.resolveRole(playerId, current.code, current.number)
    if (!role) return
    const slot = slotForRole(role)
    if (!this.activeSlots.includes(slot)) return
    sink.control({
      type: 'start', number: current.number, startAt: current.startAt,
      durationMs: current.durationMs, full: current.full,
    })
    const elapsed = Date.now() - current.startAt
    const chunks = this.slots[slot].chunks
    const nextSeq = chunks.length
      ? Math.max(0, Math.min(chunks.length - 1, current.maxChunks, Math.floor(elapsed / AUDIO_CHUNK_MS)))
      : 0
    this.cursors.set(sink, { code: current.code, number: current.number, nextSeq })
    this.pump()
  }

  removeSink(playerId: string, sink: AudioSink) {
    const set = this.sinks.get(playerId)
    if (!set) return
    set.delete(sink)
    if (!set.size) this.sinks.delete(playerId)
  }

  private basePosition(round: RoundBroadcast, track: Track) {
    return round.full ? 0 : Math.max(0, Math.min(CLIP_MS, Math.floor((track.durationMs - CLIP_MS) / 2)))
  }

  /** Load both tracks paused while players are still connecting. */
  async prepare(round: RoundBroadcast): Promise<void> {
    if (this.current) throw new GameError('Another round is already playing.')
    const slots: Slot[] = round.test ? ['host'] : SLOTS
    const ready = await this.ready(slots)
    if (!ready.ok) throw new GameError(ready.message)
    const drain = this.drainUntil - Date.now()
    if (drain > 0) await sleep(drain)
    if (this.current) throw new GameError('Another round is already playing.')

    this.activeSlots = slots
    this.slots = { host: freshBuffer(), cohost: freshBuffer() }
    this.cursors = new WeakMap()
    const current: Current = {
      ...round, state: 'preparing',
      maxChunks: Math.max(1, Math.ceil(round.durationMs / AUDIO_CHUNK_MS)),
    }
    this.current = current

    let abort!: (error: Error) => void
    const aborted = new Promise<never>((_, reject) => { abort = reject })
    aborted.catch(() => {})
    this.abortPrepare = abort
    try {
      const cues: Promise<void>[] = [
        this.daemons.host.cue(round.common.id, this.basePosition(round, round.common)),
      ]
      if (slots.length === 2) {
        cues.push(this.daemons.cohost.cue(round.odd.id, this.basePosition(round, round.odd)))
      }
      await Promise.all(cues)
      const deadline = Date.now() + PREPARE_TIMEOUT_MS
      while (true) {
        if (this.current !== current) throw new GameError('The round was cancelled.')
        const cued = slots.length === 2
          ? await Promise.all([
              this.daemons.host.cued(round.common.id, this.basePosition(round, round.common)),
              this.daemons.cohost.cued(round.odd.id, this.basePosition(round, round.odd)),
            ])
          : [await this.daemons.host.cued(round.common.id, this.basePosition(round, round.common))]
        if (cued.every(Boolean)) break
        if (Date.now() > deadline) throw new GameError('Spotify didn’t finish loading the tracks in time. Try again.')
        await Promise.race([sleep(150), aborted])
      }
      if (this.current !== current) throw new GameError('The round was cancelled.')
      current.state = 'prepared'
    } catch (error) {
      if (this.current === current) {
        this.current = undefined
        this.abortPrepare = undefined
        this.clearSlots()
        this.drainUntil = Date.now() + DRAIN_MS
        const pausedSlots = slots
        this.activeSlots = SLOTS
        await Promise.all(pausedSlots.map(slot => this.daemons[slot].pause().catch(() => {})))
        this.pauseWhenIdle(pausedSlots)
      }
      throw error instanceof GameError ? error : new GameError('Spotify couldn’t load the tracks. Try again.')
    } finally {
      if (this.abortPrepare === abort) this.abortPrepare = undefined
    }
  }

  /** Resume the preloaded tracks and wait for both first PCM frames. */
  async begin(): Promise<void> {
    const current = this.current
    if (!current || current.state !== 'prepared') throw new GameError('The tracks aren’t ready yet.')
    current.state = 'starting'
    let resolveFirst!: () => void
    let rejectFirst!: (error: Error) => void
    const first = new Promise<void>((resolve, reject) => {
      resolveFirst = resolve
      rejectFirst = reject
    })
    first.catch(() => {})
    this.first = { resolve: resolveFirst, reject: rejectFirst }

    const resumes = this.activeSlots.map(slot =>
      slot === 'host' ? this.daemons.host.resume() : this.daemons.cohost.resume())
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.all(resumes)
      if (this.current !== current) throw new GameError('The round was cancelled.')
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new GameError('Spotify didn’t start the audio in time. Try again.')), START_TIMEOUT_MS)
      })
      await Promise.race([first, timeout])
    } catch (error) {
      if (this.current === current) {
        this.current = undefined
        this.settleFirst(new Error('stopped'))
        this.clearSlots()
        this.drainUntil = Date.now() + DRAIN_MS
        const pausedSlots = this.activeSlots
        this.activeSlots = SLOTS
        await Promise.all(pausedSlots.map(slot => this.daemons[slot].pause().catch(() => {})))
        this.pauseWhenIdle(pausedSlots)
      }
      throw error instanceof GameError ? error : new GameError('Spotify couldn’t start the track. Try again.')
    } finally {
      if (timer) clearTimeout(timer)
      this.first = undefined
    }
  }

  activate(startAt: number) {
    const current = this.current
    if (!current || current.state !== 'starting') throw new Error('No broadcast to start.')
    current.state = 'playing'
    current.startAt = startAt
    this.cursors = new WeakMap()
    for (const [playerId, sinks] of this.sinks) {
      const role = this.resolveRole(playerId, current.code, current.number)
      if (!role) continue
      const slot = slotForRole(role)
      if (!this.activeSlots.includes(slot)) continue
      for (const sink of sinks) {
        sink.control({
          type: 'start', number: current.number, startAt,
          durationMs: current.durationMs, full: current.full,
        })
        this.cursors.set(sink, { code: current.code, number: current.number, nextSeq: 0 })
      }
    }
    this.pump()
    this.pumpTimer = setInterval(() => this.pump(), PUMP_MS)
  }

  async stop() {
    const current = this.current
    if (!current) return
    this.current = undefined
    this.abortPrepare?.(new Error('stopped'))
    this.abortPrepare = undefined
    this.settleFirst(new Error('stopped'))
    if (this.pumpTimer) clearInterval(this.pumpTimer)
    this.pumpTimer = undefined
    for (const sinks of this.sinks.values()) {
      for (const sink of sinks) sink.control({ type: 'stop', number: current.number })
    }
    this.drainUntil = Date.now() + DRAIN_MS
    this.clearSlots()
    this.cursors = new WeakMap()
    const slots = this.activeSlots
    await Promise.all(slots.map(slot => this.daemons[slot].pause().catch(() => {})))
    this.activeSlots = SLOTS
    this.pauseWhenIdle(slots)
  }

  // If a playback command was still resolving when we paused, go-librespot can
  // start a moment later. Pause once more unless a new round has begun.
  private pauseWhenIdle(slots: Slot[]) {
    setTimeout(() => {
      if (this.current) return
      for (const slot of slots) void this.daemons[slot].pause().catch(() => {})
    }, 1500)
  }

  private clearSlots() {
    this.slots = { host: freshBuffer(), cohost: freshBuffer() }
  }

  private settleFirst(error?: Error) {
    const waiter = this.first
    this.first = undefined
    if (!waiter) return
    if (error) waiter.reject(error)
    else waiter.resolve()
  }

  /** Pace stored frames so browsers keep only a small buffer at a time. */
  private pump() {
    const current = this.current
    if (!current || current.state !== 'playing' || current.startAt === undefined) return
    const targetSeq = Math.floor(
      (Date.now() + SEND_AHEAD_MS - current.startAt) / AUDIO_CHUNK_MS,
    )
    if (targetSeq < 0) return
    for (const [playerId, sinks] of this.sinks) {
      const role = this.resolveRole(playerId, current.code, current.number)
      if (!role) continue
      const slot = slotForRole(role)
      if (!this.activeSlots.includes(slot)) continue
      const chunks = this.slots[slot].chunks
      for (const sink of sinks) {
        const cursor = this.cursors.get(sink)
        if (!cursor || cursor.code !== current.code || cursor.number !== current.number) continue
        while (cursor.nextSeq <= targetSeq && cursor.nextSeq < chunks.length &&
               cursor.nextSeq < current.maxChunks) {
          const seq = cursor.nextSeq++
          sink.pcm(seq, chunks[seq])
        }
      }
    }
  }

  private onPcm(slot: Slot, bytes: Uint8Array) {
    const current = this.current
    if (!current || !this.activeSlots.includes(slot) || !bytes.length) return
    if (current.state === 'preparing' || current.state === 'prepared') return
    const state = this.slots[slot]
    if (state.chunks.length >= current.maxChunks) return
    const combined = state.remainder.length ? concat(state.remainder, bytes) : bytes
    let offset = 0
    while (combined.length - offset >= AUDIO_CHUNK_BYTES && state.chunks.length < current.maxChunks) {
      const chunk = combined.slice(offset, offset + AUDIO_CHUNK_BYTES)
      offset += AUDIO_CHUNK_BYTES
      const seq = state.chunks.length
      state.chunks.push(chunk)
      if (seq === 0) console.info(`[broadcast] ${slot} first PCM frame`)
      if (current.state === 'starting' &&
          this.activeSlots.every(active => this.slots[active].chunks.length)) {
        this.settleFirst()
      }
    }
    state.remainder = state.chunks.length < current.maxChunks && offset < combined.length
      ? combined.slice(offset)
      : new Uint8Array()
  }

  private onDaemonError(slot: Slot, detail: string) {
    console.error(`[broadcast] ${slot} playback error: ${detail}`)
    const current = this.current
    if (!current) return
    if (current.state === 'playing') {
      this.errorHandler?.({
        code: current.code, number: current.number, test: current.test,
        common: current.common, odd: current.odd, full: current.full, durationMs: current.durationMs,
      }, detail)
    } else if (current.state === 'starting') {
      this.settleFirst(new Error(detail))
    } else {
      this.abortPrepare?.(new Error(detail))
    }
  }
}
