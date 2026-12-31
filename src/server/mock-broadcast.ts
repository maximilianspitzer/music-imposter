import { AUDIO_CHANNELS, AUDIO_CHUNK_BYTES, AUDIO_SAMPLE_RATE, type Slot } from '../shared'
import type { BroadcasterDaemon, BroadcasterStatus } from './broadcast'
import type { CatalogTrack } from './catalog'

const mockSongs: CatalogTrack[] = [
  { id: 'song0', title: 'Night Drive', artist: 'Test band 0', artists: ['Test band 0'], durationMs: 180000, year: 2020 },
  { id: 'song1', title: 'Sidewalk Shuffle', artist: 'Test band 1', artists: ['Test band 1'], durationMs: 183000, year: 2021 },
]

function tone(frequency: number): Uint8Array {
  const bytes = new Uint8Array(AUDIO_CHUNK_BYTES)
  const view = new DataView(bytes.buffer)
  const frames = AUDIO_CHUNK_BYTES / (AUDIO_CHANNELS * 2)
  for (let i = 0; i < frames; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * frequency * i) / AUDIO_SAMPLE_RATE) * 8000)
    view.setInt16(i * 4, sample, true)
    view.setInt16(i * 4 + 2, sample, true)
  }
  return bytes
}

class MockDaemon implements BroadcasterDaemon {
  readonly slot: Slot
  readonly name: string
  private pcm = new Set<(bytes: Uint8Array) => void>()
  private errors = new Set<(message: string) => void>()
  private timer?: ReturnType<typeof setInterval>
  private first?: ReturnType<typeof setTimeout>
  private chunk: Uint8Array
  private cuedTrack?: { trackId: string; positionMs: number }

  constructor(slot: Slot, name: string, frequency: number) {
    this.slot = slot
    this.name = name
    this.chunk = tone(frequency)
  }

  start() {}
  close() { this.pause() }

  async status(): Promise<BroadcasterStatus> {
    return {
      slot: this.slot, name: this.name, deviceName: 'Mock ' + this.name,
      installed: true, reachable: true, paired: true, ready: true, configured: true,
    }
  }

  async searchGenre(genre: string, _offset: number) {
    const index = ['metal', 'techno', 'dubstep', 'reggae', 'punk'].includes(genre) ? 1 : 0
    return [mockSongs[index]]
  }

  async likedTracks() { return mockSongs }

  async cue(trackId: string, positionMs: number) {
    await this.pause()
    this.cuedTrack = { trackId, positionMs }
  }

  async cued(trackId: string, positionMs: number) {
    return this.cuedTrack?.trackId === trackId && this.cuedTrack.positionMs === positionMs
  }

  async resume() {
    if (!this.cuedTrack) throw new Error('Nothing cued')
    const emit = () => { for (const handler of this.pcm) handler(this.chunk) }
    this.first = setTimeout(() => {
      emit()
      this.timer = setInterval(emit, 100)
    }, 60)
  }

  async pause() {
    if (this.first) clearTimeout(this.first)
    if (this.timer) clearInterval(this.timer)
    this.first = undefined
    this.timer = undefined
    this.cuedTrack = undefined
  }

  onPcm(handler: (bytes: Uint8Array) => void) { this.pcm.add(handler) }
  onError(handler: (message: string) => void) { this.errors.add(handler) }
  fail(message: string) { for (const handler of this.errors) handler(message) }
}

export function createMockDaemons() {
  return {
    host: new MockDaemon('host', 'Host', 220),
    cohost: new MockDaemon('cohost', 'Co-host', 330),
  }
}
