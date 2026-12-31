import { randomBytes } from 'node:crypto'
import {
  existsSync, mkdirSync, rmSync, statSync, writeFileSync, chmodSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import type { Slot } from '../shared'
import type { BroadcasterDaemon, BroadcasterStatus } from './broadcast'
import type { CatalogTrack } from './catalog'
import { GameError } from './game'

type Options = {
  bin: string
  rootDir: string
  portBase: number
}

type SlotSpec = {
  slot: Slot
  name: string
  deviceName: string
  dir: string
  port: number
}

type LibrespotTrack = {
  uri?: string
  name?: string
  artist_names?: string[]
  duration?: number
  release_date?: string
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function asCatalogTrack(raw: LibrespotTrack | null | undefined): CatalogTrack | undefined {
  if (!raw?.uri?.startsWith('spotify:track:') || !raw.name || !raw.artist_names?.length) return undefined
  if (typeof raw.duration !== 'number') return undefined
  const artists = raw.artist_names.filter(Boolean)
  if (!artists.length) return undefined
  const yearMatch = raw.release_date?.match(/(?:^|year:)(\d{4})/)
  const year = yearMatch ? Number(yearMatch[1]) || undefined : undefined
  return {
    id: raw.uri.slice('spotify:track:'.length),
    title: raw.name,
    artist: artists.join(', '),
    artists,
    durationMs: raw.duration,
    year,
  }
}

function ensureFifo(path: string) {
  if (existsSync(path)) {
    if (statSync(path).isFIFO()) return
    rmSync(path, { force: true })
  }
  const result = Bun.spawnSync(['mkfifo', path])
  if (result.exitCode !== 0) throw new Error('mkfifo failed for ' + path)
}

function privateDir(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  try { chmodSync(path, 0o700) } catch {}
}

function configYaml(spec: SlotSpec, fifo: string, cacheDir: string) {
  return [
    'log_level: info',
    `device_id: ${randomBytes(20).toString('hex')}`,
    `device_name: ${JSON.stringify(spec.deviceName)}`,
    'device_type: computer',
    'audio_backend: pipe',
    `audio_output_pipe: ${JSON.stringify(fifo)}`,
    'audio_output_pipe_format: s16le',
    'audio_output_pipe_wait_for_reader: true',
    'server:',
    '  enabled: true',
    '  address: 127.0.0.1',
    `  port: ${spec.port}`,
    'credentials:',
    '  type: device_auth',
    'zeroconf_enabled: false',
    'bitrate: 160',
    'initial_volume: 100',
    'external_volume: true',
    'disable_autoplay: true',
    'prefer_firewall_friendly_ports: true',
    'cache:',
    '  enabled: true',
    `  dir: ${JSON.stringify(cacheDir)}`,
    'search:',
    '  enabled: true',
    'metadata:',
    '  enabled: true',
    '  max_tracks: 50',
    '',
  ].join('\n')
}

async function consume(stream: ReadableStream<Uint8Array> | undefined, onLine: (line: string) => void) {
  if (!stream) return
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let carry = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      carry += decoder.decode(value, { stream: true })
      const lines = carry.split(/\r?\n/)
      carry = lines.pop() ?? ''
      for (const line of lines) if (line.trim()) onLine(line)
    }
    if (carry.trim()) onLine(carry)
  } catch {}
}

class LibrespotDaemon implements BroadcasterDaemon {
  readonly slot: Slot
  readonly name: string
  readonly deviceName: string
  private dir: string
  private fifo: string
  private cacheDir: string
  private port: number
  private bin: string
  private binPath?: string
  private started = false
  private closed = false
  private proc?: ReturnType<typeof Bun.spawn>
  private reader?: ReturnType<typeof Bun.spawn>
  private events?: WebSocket
  private pcm = new Set<(bytes: Uint8Array) => void>()
  private errors = new Set<(message: string) => void>()
  private installError?: string
  private lastExit?: string

  constructor(spec: SlotSpec, options: Options) {
    this.slot = spec.slot
    this.name = spec.name
    this.deviceName = spec.deviceName
    this.dir = resolve(options.rootDir, spec.dir)
    this.fifo = join(this.dir, 'audio.pcm')
    this.cacheDir = join(this.dir, 'cache')
    this.port = spec.port
    this.bin = options.bin
  }

  start() {
    if (this.started) return
    this.started = true
    this.closed = false
    this.binPath = this.resolveBin()
    if (!this.binPath) {
      this.installError = `go-librespot isn’t installed (looked for ${this.bin}). Run “bun run setup:librespot” or set LIBRESPOT_BIN.`
      return
    }
    try {
      privateDir(this.dir)
      privateDir(this.cacheDir)
      ensureFifo(this.fifo)
      const config = join(this.dir, 'config.yml')
      if (!existsSync(config)) {
        writeFileSync(config, configYaml(this.spec(), this.fifo, this.cacheDir), { mode: 0o600 })
      }
    } catch (error) {
      this.installError = 'Couldn’t prepare the broadcaster config: ' + (error instanceof Error ? error.message : 'unknown error')
      return
    }
    void this.daemonLoop()
    void this.readerLoop()
    void this.eventsLoop()
  }

  close() {
    this.closed = true
    try { this.proc?.kill() } catch {}
    try { this.reader?.kill() } catch {}
    try { this.events?.close() } catch {}
  }

  onPcm(handler: (bytes: Uint8Array) => void) { this.pcm.add(handler) }
  onError(handler: (message: string) => void) { this.errors.add(handler) }

  private spec(): SlotSpec {
    return { slot: this.slot, name: this.name, deviceName: this.deviceName, dir: this.dir, port: this.port }
  }

  private resolveBin(): string | undefined {
    if (this.bin.includes('/')) return existsSync(this.bin) ? this.bin : undefined
    return Bun.which(this.bin) ?? undefined
  }

  private async request(path: string, init?: RequestInit, timeout = 2000) {
    return fetch(`http://127.0.0.1:${this.port}${path}`, {
      ...init,
      signal: AbortSignal.timeout(timeout),
    })
  }

  async status(): Promise<BroadcasterStatus> {
    const base: BroadcasterStatus = {
      slot: this.slot, name: this.name, deviceName: this.deviceName,
      installed: !!this.binPath, reachable: false, paired: false, ready: false,
      configured: existsSync(join(this.dir, 'state.json')),
    }
    if (!this.binPath) {
      return { ...base, error: this.installError ?? 'go-librespot isn’t installed.' }
    }
    let reachable = false
    let playbackReady = false
    let paired = false
    let pairing: BroadcasterStatus['pairing']
    try {
      const [rootRes, statusRes, authRes] = await Promise.all([
        this.request('/', undefined, 700),
        this.request('/status', undefined, 700),
        this.request('/auth/code', undefined, 700),
      ])
      if (rootRes.ok) {
        reachable = true
        const root = await rootRes.json().catch(() => null) as { playback_ready?: boolean } | null
        playbackReady = root?.playback_ready === true
      }
      if (statusRes.status === 200) paired = true
      if (authRes.status === 200) {
        const data = await authRes.json().catch(() => null) as { url?: string; code?: string; expires_at?: string } | null
        if (data?.url && data?.code) pairing = { url: data.url, code: data.code, expiresAt: data.expires_at }
      }
    } catch {
      // The daemon is still booting or not running.
    }
    return {
      ...base,
      reachable, paired, pairing,
      ready: reachable && paired && playbackReady,
      error: !reachable ? (this.lastExit ?? 'Starting…') : undefined,
    }
  }

  async searchGenre(genre: string, offset: number): Promise<CatalogTrack[]> {
    const query = new URLSearchParams({ q: 'genre:' + genre, offset: String(offset), limit: '10' })
    const response = await this.request('/search/tracks?' + query, undefined, 8000).catch(() => null)
    if (!response) throw new GameError(`The ${this.name} broadcaster is not reachable.`)
    if (response.status === 204) throw new GameError(`Pair the ${this.name} Spotify account at /pair.`)
    if (response.status === 429) throw new GameError('Spotify is busy. Try again in a minute.')
    if (!response.ok) {
      console.error(`[broadcast] ${this.slot} search failed: ${response.status}`)
      throw new GameError('Spotify couldn’t search for songs. Try again.')
    }
    const data = await response.json().catch(() => null) as { items?: LibrespotTrack[] } | null
    return (data?.items ?? []).flatMap(item => {
      const track = asCatalogTrack(item)
      return track ? [track] : []
    })
  }

  async likedTracks(): Promise<CatalogTrack[]> {
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      const response = await this.request(
        '/context/tracks?uri=' + encodeURIComponent('spotify:collection:tracks'), undefined, 5000,
      ).catch(() => null)
      if (!response) throw new GameError(`The ${this.name} broadcaster is not reachable.`)
      if (response.status === 204) throw new GameError(`Pair the ${this.name} Spotify account at /pair.`)
      if (response.status === 404) {
        throw new GameError('Liked Songs needs metadata enabled in the broadcaster config. Try Genre mix.')
      }
      if (!response.ok) {
        console.error(`[broadcast] ${this.slot} liked songs failed: ${response.status}`)
        throw new GameError('Spotify couldn’t load Liked Songs. Try Genre mix.')
      }
      const data = await response.json().catch(() => null) as {
        ready?: boolean; length?: number; cached?: number; tracks?: { track?: LibrespotTrack | null }[]
      } | null
      if (data?.ready && typeof data.cached === 'number' && data.cached >= (data.length ?? 0)) {
        return (data.tracks ?? []).flatMap(entry => {
          const track = asCatalogTrack(entry.track)
          return track ? [track] : []
        })
      }
      await sleep(200)
    }
    throw new GameError('Liked Songs is taking too long. Try Genre mix.')
  }

  async cue(trackId: string, positionMs: number): Promise<void> {
    const response = await this.request('/player/play', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uri: 'spotify:track:' + trackId, position: positionMs, paused: true }),
    }, 5000).catch(() => null)
    if (!response?.ok) {
      console.error(`[broadcast] ${this.slot} cue failed: ${response?.status ?? 'network'}`)
      throw new GameError(`The ${this.name} broadcaster couldn’t load the track.`)
    }
  }

  async cued(trackId: string, positionMs: number): Promise<boolean> {
    try {
      const response = await this.request('/status', undefined, 1200)
      if (!response.ok) return false
      const data = await response.json().catch(() => null) as {
        paused?: boolean; stopped?: boolean; buffering?: boolean
        track?: { uri?: string; position?: number } | null
      } | null
      const track = data?.track
      return !!track && track.uri === 'spotify:track:' + trackId &&
        data?.paused === true && data.stopped === false && data.buffering === false &&
        typeof track.position === 'number' && Math.abs(track.position - positionMs) <= 1500
    } catch {
      return false
    }
  }

  async resume(): Promise<void> {
    const response = await this.request('/player/resume', { method: 'POST' }, 2500).catch(() => null)
    if (!response?.ok) {
      console.error(`[broadcast] ${this.slot} resume failed: ${response?.status ?? 'network'}`)
      throw new GameError(`The ${this.name} broadcaster couldn’t start the track.`)
    }
  }

  async pause(): Promise<void> {
    await this.request('/player/pause', { method: 'POST' }, 2500).catch(() => null)
  }

  private async daemonLoop() {
    while (!this.closed) {
      if (!this.binPath) return
      let proc: ReturnType<typeof Bun.spawn>
      try {
        proc = Bun.spawn([this.binPath, '--config_dir', this.dir], {
          cwd: this.dir, stdout: 'pipe', stderr: 'pipe',
        })
      } catch (error) {
        this.installError = 'Couldn’t start go-librespot: ' + (error instanceof Error ? error.message : 'unknown error')
        await sleep(3000)
        continue
      }
      this.proc = proc
      this.lastExit = undefined
      void consume(proc.stdout as ReadableStream<Uint8Array> | undefined, line => console.log(`[${this.slot}] ${line}`))
      void consume(proc.stderr as ReadableStream<Uint8Array> | undefined, line => console.error(`[${this.slot}] ${line}`))
      const code = await proc.exited
      if (this.proc === proc) this.proc = undefined
      if (this.closed) return
      this.lastExit = `go-librespot exited (${code}); restarting…`
      console.error(`[broadcast] ${this.slot} ${this.lastExit}`)
      await sleep(1500)
    }
  }

  private async readerLoop() {
    while (!this.closed) {
      if (!this.binPath) return
      let reader: ReturnType<typeof Bun.spawn>
      try {
        reader = Bun.spawn(['cat', this.fifo], { stdout: 'pipe', stderr: 'ignore' })
      } catch {
        await sleep(500)
        continue
      }
      this.reader = reader
      const stream = reader.stdout as ReadableStream<Uint8Array> | undefined
      if (!stream) { await sleep(200); continue }
      const input = stream.getReader()
      try {
        while (!this.closed) {
          const { done, value } = await input.read()
          if (done) break
          if (value?.byteLength) for (const handler of this.pcm) handler(value)
        }
      } catch (error) {
        console.error(`[broadcast] ${this.slot} PCM reader failed`, error)
      }
      try { reader.kill() } catch {}
      if (this.closed) return
      await sleep(40)
    }
  }

  private async eventsLoop() {
    while (!this.closed) {
      if (!this.binPath) return
      await new Promise<void>(resolvePromise => {
        let settled = false
        const finish = (delay: number) => {
          if (settled) return
          settled = true
          if (this.closed) resolvePromise()
          else setTimeout(resolvePromise, delay)
        }
        let ws: WebSocket
        try {
          ws = new WebSocket(`ws://127.0.0.1:${this.port}/events`)
        } catch {
          finish(1500)
          return
        }
        this.events = ws
        ws.onmessage = event => {
          try {
            const msg = JSON.parse(String(event.data)) as { type?: string; data?: Record<string, unknown> }
            if (msg.type === 'playback_error') {
              const data = msg.data ?? {}
              const detail = [data.stage, data.kind, data.message].filter(Boolean).join(': ')
              for (const handler of this.errors) handler(detail || 'playback_error')
            }
          } catch {}
        }
        ws.onclose = () => finish(1500)
        ws.onerror = () => { try { ws.close() } catch { finish(1500) } }
      })
    }
  }
}

export function createLibrespotDaemons(options: Options) {
  const specs: SlotSpec[] = [
    { slot: 'host', name: 'Host', deviceName: 'Music Imposter Host', dir: 'host', port: options.portBase },
    { slot: 'cohost', name: 'Co-host', deviceName: 'Music Imposter Co-host', dir: 'cohost', port: options.portBase + 1 },
  ]
  return {
    host: new LibrespotDaemon(specs[0], options),
    cohost: new LibrespotDaemon(specs[1], options),
  }
}
