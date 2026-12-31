import { Game, GameError } from './game'
import type { BroadcastManager } from './broadcast'

const START_LEAD_MS = 1200

type Active = {
  code: string
  number: number
  prepared: boolean
  starting: boolean
  started: boolean
}

export type Coordinator = {
  sync(now?: number): Promise<void>
  stop(): Promise<void>
}

/**
 * Watches loading rounds. It preloads both tracks as soon as a round exists,
 * while players are still connecting. Once every player is audio-ready it
 * resumes the preloaded tracks, waits for the first PCM frames, then fixes one
 * shared start time and lets the manager pace frames to each role.
 */
export function createCoordinator(game: Game, broadcast: BroadcastManager): Coordinator {
  let active: Active | undefined
  let queue: Promise<void> = Promise.resolve()

  async function doSync(now: number) {
    const rounds = game.activeRounds(now)
    if (active) {
      const info = rounds.find(r => r.code === active!.code && r.number === active!.number)
      const expired = info?.startAt !== undefined && now >= info.startAt + info.durationMs
      const alive = info && !info.hasResult && !info.ended && !expired &&
        (info.phase === 'loading' || info.phase === 'listening')
      if (!alive) {
        active = undefined
        await broadcast.stop()
      }
    }

    if (active) {
      if (!active.prepared || active.starting || active.started) return
      const info = rounds.find(r => r.code === active!.code && r.number === active!.number)
      if (!info || info.phase !== 'loading' || info.startAt !== undefined || info.ready < info.players) return
      const current = active
      current.starting = true
      void (async () => {
        try {
          await broadcast.begin()
          const still = game.activeRounds(Date.now()).find(r => r.code === current.code && r.number === current.number)
          if (active !== current || !still || still.startAt !== undefined ||
              still.hasResult || still.ended || still.phase !== 'loading') return
          const startAt = Date.now() + START_LEAD_MS
          if (!game.beginBroadcast(current.code, current.number, startAt)) {
            throw new GameError('The room changed. Try again.')
          }
          broadcast.activate(startAt)
          current.started = true
        } catch (error) {
          const message = error instanceof GameError ? error.message : 'Spotify couldn’t start the round. Try again.'
          if (active === current) {
            active = undefined
            await broadcast.stop().catch(() => {})
          }
          game.failBroadcast(current.code, current.number, message)
        }
      })()
      return
    }

    const candidate = rounds.find(r =>
      !r.hasResult && !r.ended && r.phase === 'loading' && r.startAt === undefined)
    if (!candidate) return
    const current: Active = {
      code: candidate.code, number: candidate.number,
      prepared: false, starting: false, started: false,
    }
    active = current
    void (async () => {
      try {
        await broadcast.prepare({
          code: candidate.code,
          number: candidate.number,
          test: candidate.test,
          common: candidate.common,
          odd: candidate.odd,
          full: candidate.full,
          durationMs: candidate.durationMs,
        })
        if (active !== current) return
        current.prepared = true
        void sync()
      } catch (error) {
        const message = error instanceof GameError ? error.message : 'Spotify couldn’t load the tracks. Try again.'
        if (active === current) {
          active = undefined
          await broadcast.stop().catch(() => {})
        }
        game.failBroadcast(current.code, current.number, message)
      }
    })()
  }

  function sync(now = Date.now()) {
    const run = queue
      .then(() => doSync(now))
      .catch(error => console.error('Broadcast sync failed', error))
    queue = run
    return run
  }

  return {
    sync,
    async stop() {
      active = undefined
      await broadcast.stop()
    },
  }
}
