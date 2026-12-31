import { randomInt } from 'node:crypto'
import { isSource, type Source } from '../genres'
import {
  CLIP_MS, CODE_LENGTH, MIN_PLAYERS,
  type Action, type Phase, type Player, type Role, type RoomView, type Track,
} from '../shared'

export class GameError extends Error {}

type Member = Player & { lastSeen: number }
type Round = {
  imposter: Member
  common: Track
  odd: Track
  loadingAt: number
  ready: Set<string>
  full: boolean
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

const PRESENCE_MS = 35_000
const LOAD_MS = 45_000
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const pick = <T>(list: T[]) => list[randomInt(list.length)]
const publicPlayer = ({ id, name }: Member): Player => ({ id, name })

function phase(room: Room, now: number): Phase {
  const round = room.round
  if (!round) return 'lobby'
  if (round.result) return 'results'
  if (!round.startAt) return 'loading'
  return !round.ended && now < round.startAt + round.durationMs ? 'listening' : 'voting'
}

function logAudio(room: Room, event: string, now: number) {
  const round = room.round
  console.info({
    message: 'audio ' + event,
    room: room.code,
    round: room.number,
    elapsedMs: round && round.startAt ? now - round.startAt : undefined,
    players: room.players.length,
    ready: round?.ready.size,
    phase: phase(room, now),
  })
}

function beginRound(room: Room, player: Member, common: Track, odd: Track, full: boolean, now: number) {
  room.recent = [...(room.recent ?? []), common.id, odd.id].slice(-10)
  room.round = {
    common, odd,
    // Solo test rounds always use the Host broadcaster's common track, so they
    // can be verified with only one paired Spotify account.
    imposter: room.test ? { id: 'test-imposter', name: 'Imposter', lastSeen: now } : pick(room.players),
    loadingAt: now, full,
    durationMs: full ? Math.max(common.durationMs, odd.durationMs) : CLIP_MS,
    ready: new Set(), votes: new Map(),
  }
  room.number++
  room.message = undefined
  logAudio(room, 'start', now)
}

function cancel(room: Room, message: string) {
  room.round = undefined
  room.message = message
}

export type GameState = {
  rooms: Map<string, Room>
  seats: Map<string, { room: Room; player: Member }>
}

export type ActiveRound = {
  code: string
  number: number
  phase: Phase
  test: boolean
  imposterId: string
  common: Track
  odd: Track
  full: boolean
  durationMs: number
  startAt?: number
  ended: boolean
  players: number
  ready: number
  hasResult: boolean
}

// The keys are anonymous browser identities. Only room-local IDs leave the server.
export class Game {
  private rooms: GameState['rooms']
  private seats: GameState['seats']

  constructor(state?: GameState) {
    this.rooms = state?.rooms ?? new Map()
    this.seats = state?.seats ?? new Map()
  }

  // Keep both indexes together so structured clone preserves shared references.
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
      else if (room.round && !room.round.startAt && now - room.round.loadingAt > LOAD_MS) {
        logAudio(room, 'timeout', now)
        if (room.test) this.leave(id)
        else cancel(room, 'A player couldn’t start the audio. Try again.')
      }
    }
  }

  /** Called by the local audio coordinator once both Spotify broadcasters produced their first frame. */
  beginBroadcast(code: string, number: number, startAt: number, now = Date.now()): boolean {
    const room = this.rooms.get(code)
    const round = room?.round
    if (!room || !round || room.number !== number || round.startAt || round.result || round.ended) return false
    if (round.ready.size !== room.players.length) return false
    round.startAt = startAt
    logAudio(room, 'started', now)
    return true
  }

  /** Cancel a round when the local Spotify broadcasters fail to start. */
  failBroadcast(code: string, number: number, message: string): boolean {
    const room = this.rooms.get(code)
    const round = room?.round
    if (!room || !round || room.number !== number || round.result) return false
    logAudio(room, 'failed', Date.now())
    cancel(room, message)
    return true
  }

  activeRounds(now = Date.now()): ActiveRound[] {
    const rounds: ActiveRound[] = []
    for (const room of this.rooms.values()) {
      const round = room.round
      if (!round) continue
      rounds.push({
        code: room.code,
        number: room.number,
        phase: phase(room, now),
        test: !!room.test,
        imposterId: round.imposter.id,
        common: round.common,
        odd: round.odd,
        full: round.full,
        durationMs: round.durationMs,
        startAt: round.startAt,
        ended: !!round.ended,
        players: room.players.length,
        ready: round.ready.size,
        hasResult: !!round.result,
      })
    }
    return rounds
  }

  roomCodeFor(id: string): string | undefined {
    return this.seats.get(id)?.room.code
  }

  roleFor(id: string, code: string, number: number): Role | undefined {
    const seat = this.seats.get(id)
    if (!seat || seat.room.code !== code) return undefined
    const round = seat.room.round
    if (!round || seat.room.number !== number) return undefined
    return seat.player === round.imposter ? 'odd' : 'common'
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
    if (action.type === 'cancel') {
      logAudio(room, 'cancel', now)
      if (room.test) return this.leave(user.id)
      if (phase(room, now) !== 'voting') cancel(room, 'A player stopped the round.')
    } else if (action.type === 'ready') {
      round.ready.add(player.id)
      logAudio(room, action.type, now)
    } else if (action.type === 'end') {
      if (players[0] !== player || !round.full || phase(room, now) !== 'listening') {
        throw new GameError('Only the host can end a full song early.')
      }
      round.ended = true
      logAudio(room, 'end', now)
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
        view.readyCount = round.ready.size
        view.startAt = round.startAt
      }
    }
    return view
  }
}
