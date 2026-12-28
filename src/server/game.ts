import { randomInt } from 'node:crypto'
import { isSource, type Source } from '../genres'
import { playbackReasons, CLIP_MS, CODE_LENGTH, MIN_PLAYERS, type Action, type Player, type RoomView, type Track } from '../shared'

export class GameError extends Error {}

type Member = Player & { lastSeen: number }
type Round = {
  imposter: Member
  common: Track
  odd: Track
  loadingAt: number
  ready: Set<string>
  playing: Set<string>
  full: boolean
  playAt?: number
  startAt?: number
  durationMs: number
  ended?: boolean
  votes: Map<string, string>
  result?: RoomView['result']
}
type Room = {
  test?: boolean
  code: string
  players: Member[]
  recent?: string[]
  number: number
  round?: Round
  message?: string
}

type SelectSongs = (source: Source, recent: string[], full: boolean) => Promise<{ common: Track; odd: Track }>

const playbackEvents = new Set([
  'advancing', 'muted', 'fixed-volume', 'paused', 'hold', 'retry', 'resume', 'mismatch', 'blocked', 'resumed',
  'sdk-drm', 'sdk-network', 'sdk-autoplay', 'sdk-track', 'sdk-decode', 'sdk-other', 'sdk-aborted',
])
const PRESENCE_MS = 35_000
const LOAD_MS = 45_000
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const pick = <T>(list: T[]) => list[randomInt(list.length)]
const publicPlayer = ({ id, name }: Member): Player => ({ id, name })

function phase(room: Room, now: number): RoomView['phase'] {
  const round = room.round
  if (!round) return 'lobby'
  if (round.result) return 'results'
  if (!round.startAt) return 'loading'
  return !round.ended && now < round.startAt + round.durationMs ? 'listening' : 'voting'
}

function logAudio(room: Room, event: string, now: number, player?: Member) {
  const round = room.round!
  console.info({
    message: 'spotify-audio ' + event, round: room.number, roundTime: round.loadingAt,
    seat: player ? room.players.indexOf(player) + 1 : undefined,
    elapsedMs: now - round.loadingAt, launchDeltaMs: round.playAt && now - round.playAt,
    players: room.players.length, ready: round.ready.size, playing: round.playing.size,
    phase: phase(room, now), full: round.full,
  })
}

function beginRound(room: Room, player: Member, common: Track, odd: Track, full: boolean, now: number) {
  room.recent = [...(room.recent ?? []), common.id, odd.id].slice(-10)
  room.round = {
    common, odd, imposter: pick(room.players), loadingAt: now, full,
    durationMs: full ? Math.max(common.durationMs, odd.durationMs) : CLIP_MS,
    ready: new Set(), playing: new Set(), votes: new Map(),
  }
  room.number++
  logAudio(room, 'start', now, player)
  room.message = undefined
}

function cancel(room: Room, message: string) {
  room.round = undefined
  room.message = message
}

export type GameState = {
  rooms: Map<string, Room>
  seats: Map<string, { room: Room; player: Member }>
}

// The keys are private Spotify identities. Only room-local IDs leave the server.
export class Game {
  private rooms: GameState['rooms']
  private seats: GameState['seats']

  constructor(state?: GameState) {
    this.rooms = state?.rooms ?? new Map()
    this.seats = state?.seats ?? new Map()
  }

  // Store both indexes together so structured clone preserves shared player references.
  snapshot(): GameState | undefined {
    if (this.rooms.size) return { rooms: this.rooms, seats: this.seats }
  }

  private join(user: Player, room: Room, now: number) {
    if (room.round && !room.round.result) throw new GameError('A round is in progress.')
    if (room.round?.result) room.round = undefined
    let name = user.name
    let suffix = 2
    while (room.players.some(p => p.name === name)) name = user.name + ' ' + suffix++
    const player = { name, id: crypto.randomUUID(), lastSeen: now }
    room.players.push(player)
    this.seats.set(user.id, { room, player })
  }

  leave(id: string) {
    const seat = this.seats.get(id)
    if (!seat) return
    const { room, player } = seat
    this.seats.delete(id)
    room.players.splice(room.players.indexOf(player), 1)
    if (!room.players.length) this.rooms.delete(room.code)
    else if (room.round?.result) room.round = undefined
    else if (room.round) cancel(room, player.name + ' left. Start a new round.')
  }

  sweep(now = Date.now()) {
    for (const [id, { player, room }] of this.seats) {
      if (now - player.lastSeen > PRESENCE_MS) this.leave(id)
      else if (room.test && phase(room, now) === 'voting') this.leave(id)
      else if (room.round && !room.round.startAt && now - (room.round.playAt ?? room.round.loadingAt) > LOAD_MS) {
        logAudio(room, 'timeout', now)
        if (room.test) this.leave(id)
        else cancel(room, 'A player couldn’t load Spotify. Try again.')
      }
    }
  }

  async act(user: Player, action: Action, select: SelectSongs, now = Date.now()) {
    const seat = this.seats.get(user.id)
    if (action.type === 'leave') return this.leave(user.id)
    if (action.type === 'test') {
      if (seat) throw new GameError('Leave your current room first.')
      const { common, odd } = await select('mix', [], false)
      if (this.seats.has(user.id)) throw new GameError('Leave your current room first.')
      const room: Room = { test: true, code: crypto.randomUUID(), players: [], number: 0 }
      this.rooms.set(room.code, room)
      this.join(user, room, now)
      beginRound(room, room.players[0], common, odd, false, now)
      return
    }
    if (action.type === 'create' || action.type === 'join') {
      if (seat) throw new GameError('Leave your current room first.')
      if (action.type === 'join') {
        const room = this.rooms.get(action.code)
        if (!room || room.test) throw new GameError('Room not found. Check the code.')
        return this.join(user, room, now)
      }
      let code: string
      do {
        code = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
      } while (this.rooms.has(code))
      const room: Room = { code, players: [], number: 0 }
      this.rooms.set(code, room)
      return this.join(user, room, now)
    }

    if (!seat) throw new GameError('Join a room first.')
    const { room, player } = seat
    const { round, players } = room
    if (action.type === 'start') {
      if (players[0] !== player) throw new GameError('Only the host can start.')
      if (players.length < MIN_PLAYERS) throw new GameError('You need three players.')
      if (round && !round.result) throw new GameError('Round already started.')
      const { source = 'mix', full = false } = action
      if (!isSource(source) || typeof full !== 'boolean') throw new GameError('Choose a music source and length.')
      const { common, odd } = await select(source, room.recent ?? [], full)
      // The room may have changed while Spotify was responding.
      if (players[0] !== player || room.round !== round || players.length < MIN_PLAYERS) {
        throw new GameError('The room changed. Try again.')
      }
      beginRound(room, player, common, odd, full, now)
      return
    }

    if (!round || round.result || action.number !== room.number) throw new GameError('Round changed.')
    if (action.type === 'audioTrace') {
      if (typeof action.event !== 'string' || !(
        playbackReasons.has(action.event) || playbackEvents.has(action.event) || /^(http|transfer)-[245]\d{2}$/.test(action.event)
      )) {
        throw new GameError('Invalid playback trace.')
      }
      logAudio(room, action.event, now, player)
    } else if (action.type === 'audioIssue') {
      if (typeof action.reason !== 'string' ||
          !/^((play|transfer)-[45]\d{2}|play-network|token|device|playback|park|volume|cue-timeout|play-timeout|authentication_error|initialization_error|account_error)$/.test(action.reason)) {
        throw new GameError('Invalid playback issue.')
      }
      if (!round.startAt) {
        round.playing.delete(player.id)
        if (!round.playAt) round.ready.delete(player.id)
      }
      logAudio(room, action.reason, now, player)
    } else if (action.type === 'failed') {
      // Older clients sent this automatically on any Spotify failure.
      logAudio(room, 'legacy-failure', now, player)
      throw new GameError('Refresh this page to reconnect audio.')
    } else if (action.type === 'cancel') {
      logAudio(room, 'cancel', now, player)
      if (room.test) return this.leave(user.id)
      if (phase(room, now) !== 'voting') cancel(room, 'A player stopped the round.')
    } else if (action.type === 'ready') {
      round.ready.add(player.id)
      if (!round.playAt && round.ready.size === players.length) round.playAt = now + 1800
      logAudio(room, action.type, now, player)
    } else if (action.type === 'playing') {
      if (!round.playAt || now < round.playAt - 250) throw new GameError('Wait for the other players.')
      round.playing.add(player.id)
      // One clock for both tracks. Slow autoplay must not eat into anyone's turn.
      if (!round.startAt && round.playing.size === players.length) {
        round.startAt = Math.max(round.playAt, now)
      }
      logAudio(room, action.type, now, player)
    } else if (action.type === 'end') {
      if (players[0] !== player || !round.full || phase(room, now) !== 'listening') {
        throw new GameError('Only the host can end a full song early.')
      }
      round.ended = true
    } else if (action.type === 'vote') {
      if (phase(room, now) !== 'voting') throw new GameError('Voting hasn’t started.')
      if (round.votes.has(player.id)) throw new GameError('You already voted.')
      if (action.target === player.id || !players.some(p => p.id === action.target)) {
        throw new GameError('Choose another player.')
      }
      round.votes.set(player.id, action.target)
      if (round.votes.size === players.length) {
        const counts: Record<string, number> = Object.fromEntries(players.map(p => [p.id, 0]))
        for (const id of round.votes.values()) counts[id]++
        const { imposter, common, odd } = round
        const caught = players.every(p => p === imposter || counts[p.id] < counts[imposter.id])
        round.result = { imposter: publicPlayer(imposter), caught, counts, common, odd }
      }
    } else throw new GameError('Unknown action.')
  }

  view(id: string, now = Date.now()): RoomView | undefined {
    const seat = this.seats.get(id)
    if (!seat) return
    const { room, player } = seat
    if (room.test && phase(room, now) === 'voting') {
      this.leave(id)
      return
    }
    player.lastSeen = now
    const { code, players, number, round, message } = room
    const view: RoomView = {
      code, players: players.map(publicPlayer), number, message,
      host: players[0] === player, me: player.id, phase: phase(room, now),
    }
    if (round) {
      if (round.result) view.result = round.result
      else if (view.phase === 'voting') {
        view.votes = round.votes.size
        view.myVote = round.votes.get(player.id)
      } else {
        const { id, durationMs } = player === round.imposter ? round.odd : round.common
        view.track = { id, durationMs }
        view.full = round.full
        view.durationMs = round.durationMs
        view.readyCount = round.playAt ? round.playing.size : round.ready.size
        view.playAt = round.playAt
        view.startAt = round.startAt
      }
    }
    return view
  }
}
