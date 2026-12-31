import { AUDIO_CHANNELS, AUDIO_SAMPLE_RATE } from '../shared'

let context: AudioContext | undefined

export function getAudioContext(): AudioContext | undefined {
  if (typeof window === 'undefined') return undefined
  if (context) return context
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return undefined
  try {
    context = new Ctor({ sampleRate: AUDIO_SAMPLE_RATE, latencyHint: 'interactive' })
  } catch {
    context = new Ctor()
  }
  return context
}

export async function ensureAudioRunning(): Promise<boolean> {
  const ctx = getAudioContext()
  if (!ctx) return false
  if (ctx.state !== 'running') {
    try { await ctx.resume() } catch {}
  }
  return ctx.state === 'running'
}

// Call synchronously inside a tap so mobile browsers allow later rounds to play.
export function unlockAudio() {
  const ctx = getAudioContext()
  if (!ctx) return
  if (ctx.state !== 'running') void ctx.resume().catch(() => {})
  try {
    const source = ctx.createBufferSource()
    source.buffer = ctx.createBuffer(1, 1, ctx.sampleRate)
    source.connect(ctx.destination)
    source.start(0)
  } catch {}
}

export function pcmToChannels(bytes: Uint8Array): [Float32Array, Float32Array] {
  const frames = Math.floor(bytes.byteLength / (AUDIO_CHANNELS * 2))
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0; i < frames; i++) {
    left[i] = view.getInt16(i * 4, true) / 32768
    right[i] = view.getInt16(i * 4 + 2, true) / 32768
  }
  return [left, right]
}

export function decodePcm(seq: number, bytes: Uint8Array): { seq: number; buffer: AudioBuffer } | null {
  const ctx = getAudioContext()
  if (!ctx) return null
  const [left, right] = pcmToChannels(bytes)
  if (!left.length) return null
  const buffer = ctx.createBuffer(AUDIO_CHANNELS, left.length, AUDIO_SAMPLE_RATE)
  buffer.getChannelData(0).set(left)
  buffer.getChannelData(1).set(right)
  return { seq, buffer }
}
