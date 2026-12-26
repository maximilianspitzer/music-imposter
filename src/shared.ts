export const CLIP_MS = 30_000
export const CODE_LENGTH = 4
export const MIN_PLAYERS = 3

export type Player = { id: string; name: string }
export type Track = { id: string; title: string; artist: string }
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
  track?: Track
  startAt?: number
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
  | { type: 'start' }
  | { type: 'leave' }
  | { type: 'ready' | 'failed'; number: number }
  | { type: 'vote'; number: number; target: string }
