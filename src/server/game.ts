import { randomInt } from 'node:crypto'
import { CLIP_MS, CODE_LENGTH, MIN_PLAYERS, type Action, type Player, type RoomView, type Track } from '../shared'

export class GameError extends Error {}

type Member = Player & { lastSeen: number }
type Round = {
  imposter: Member
  common: Track
  odd: Track
  loadingAt: number
  ready: Set<string>
  startAt?: number
  votes: Map<string, string>
  result?: RoomView['result']
}
type Room = {
  code: string
  players: Member[]
  tracks?: Track[]
  number: number
  round?: Round
  message?: string
}

const PRESENCE_MS = 35_000
const LOAD_MS = 25_000
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const pick = <T>(list: T[]) => list[randomInt(list.length)]
const publicPlayer = ({ id, name }: Member): Player => ({ id, name })

function phase(room: Room, now: number): RoomView['phase'] {
  const round = room.round
  if (!round) return 'lobby'
  if (round.result) return 'results'
  if (!round.startAt) return 'loading'
  return now < round.startAt + CLIP_MS ? 'listening' : 'voting'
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
    if (room.players[0] === player) room.tracks = undefined
    room.players.splice(room.players.indexOf(player), 1)
    if (!room.players.length) this.rooms.delete(room.code)
    else if (room.round?.result) room.round = undefined
    else if (room.round) cancel(room, player.name + ' left. Start a new round.')
  }

  sweep(now = Date.now()) {
    for (const [id, { player, room }] of this.seats) {
      if (now - player.lastSeen > PRESENCE_MS) this.leave(id)
      else if (room.round && !room.round.startAt && now - room.round.loadingAt > LOAD_MS) {
        cancel(room, 'A player couldn’t load Spotify. Try again.')
      }
    }
  }

  async act(user: Player, action: Action, getTracks: () => Promise<Track[]>, now = Date.now()) {
    const seat = this.seats.get(user.id)
    if (action.type === 'leave') return this.leave(user.id)
    if (action.type === 'create' || action.type === 'join') {
      if (seat) throw new GameError('Leave your current room first.')
      if (action.type === 'join') {
        const room = this.rooms.get(action.code)
        if (!room) throw new GameError('Room not found. Check the code.')
        return this.join(user, room, now)
      }
      // Check the host's library before asking friends to join.
      const tracks = await getTracks()
      if (this.seats.has(user.id)) throw new GameError('Leave your current room first.')
      let code: string
      do {
        code = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
      } while (this.rooms.has(code))
      const room: Room = { code, players: [], number: 0, tracks }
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
      const tracks = room.tracks ?? await getTracks()
      // The room may have changed while Spotify was responding.
      if (players[0] !== player || room.round !== round || players.length < MIN_PLAYERS) {
        throw new GameError('The room changed. Try again.')
      }
      const fresh = tracks.filter(t => t.id !== round?.common.id && t.id !== round?.odd.id)
      room.tracks = tracks
      const pool = fresh.length >= 2 ? fresh : tracks
      const common = pick(pool)
      const odd = pick(pool.filter(t => t.id !== common.id))
      room.round = {
        common, odd, imposter: pick(players), loadingAt: now, ready: new Set(), votes: new Map(),
      }
      room.number++
      room.message = undefined
      return
    }

    if (!round || round.result || action.number !== room.number) throw new GameError('Round changed.')
    if (action.type === 'failed') {
      if (phase(room, now) !== 'voting') cancel(room, 'A player couldn’t load Spotify. Try again.')
    } else if (action.type === 'ready') {
      round.ready.add(player.id)
      if (!round.startAt && round.ready.size === players.length) round.startAt = now + 1800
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
        view.track = player === round.imposter ? round.odd : round.common
        view.readyCount = round.ready.size
        view.startAt = round.startAt
      }
    }
    return view
  }
}
