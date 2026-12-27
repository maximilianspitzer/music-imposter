import type { Source } from './genres'

export const CLIP_MS = 30_000
export const CODE_LENGTH = 4
export const MIN_PLAYERS = 3

export type Player = { id: string; name: string }
export type Track = { id: string; title: string; artist: string; durationMs: number }
export type Phase = 'lobby' | 'loading' | 'listening' | 'voting' | 'results'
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
  playAt?: number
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
  | { type: 'create' }
  | { type: 'join'; code: string }
  | { type: 'start'; source?: Source; full?: boolean }
  | { type: 'leave' }
  | { type: 'ready' | 'playing' | 'failed' | 'end'; number: number }
  | { type: 'vote'; number: number; target: string }
