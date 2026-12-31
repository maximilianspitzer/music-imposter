import type { Source } from './genres'

export const CLIP_MS = 30_000
export const CODE_LENGTH = 4
export const MIN_PLAYERS = 3

// The local broadcaster sends raw stereo PCM in short, fixed-size frames. Every
// client receives the same frame sequence, so its absolute playback time is
// simply round.startAt + sequence * AUDIO_CHUNK_MS.
export const AUDIO_SAMPLE_RATE = 44_100
export const AUDIO_CHANNELS = 2
export const AUDIO_BYTES_PER_SAMPLE = 2
export const AUDIO_CHUNK_MS = 100
export const AUDIO_CHUNK_BYTES =
  AUDIO_SAMPLE_RATE * AUDIO_CHANNELS * AUDIO_BYTES_PER_SAMPLE * (AUDIO_CHUNK_MS / 1000)

export type BroadcastStatusView = {
  slot: Slot
  name: string
  deviceName: string
  installed: boolean
  reachable: boolean
  paired: boolean
  ready: boolean
  configured?: boolean
  pairing?: { url: string; code: string; expiresAt?: string }
  error?: string
}

export type Player = { id: string; name: string }
export type Track = { id: string; title: string; artist: string; durationMs: number }
export type Phase = 'lobby' | 'loading' | 'listening' | 'voting' | 'results'
export type Role = 'common' | 'odd'
export type Slot = 'host' | 'cohost'
export type RoomView = {
  code: string
  players: Player[]
  host: boolean
  me: string
  phase: Phase
  number: number
  message?: string
  readyCount?: number
  track?: Pick<Track, 'id' | 'durationMs'>
  full?: boolean
  startAt?: number
  durationMs?: number
  votes?: number
  myVote?: string
  result?: {
    imposter: Player
    caught: boolean
    counts: Record<string, number>
    common: Track
    odd: Track
  }
}

export type Snapshot = {
  now: number
  name?: string
  room?: RoomView
  inviteOrigin: string
  error?: string
}
export type Action =
  | { type: 'create'; name?: string }
  | { type: 'test'; name?: string }
  | { type: 'join'; code: string; name?: string }
  | { type: 'start'; source?: Source; full?: boolean }
  | { type: 'leave' }
  | { type: 'ready' | 'end' | 'cancel'; number: number }
  | { type: 'vote'; number: number; target: string }

// Control frames travel as JSON over the same socket as the binary PCM frames.
export type AudioControl =
  | { type: 'start'; number: number; startAt: number; durationMs: number; full: boolean }
  | { type: 'stop'; number: number }
