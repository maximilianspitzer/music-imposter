import { DurableObject } from 'cloudflare:workers'
import { createApi } from './api'
import { Game, type GameState } from './game'

interface Env {
  SPOTIFY_CLIENT_ID: string
  BETTER_AUTH_SECRET: string
}

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import('./worker')
      durableNamespaces: 'Rooms'
    }
  }
}

export default {
  fetch(request, _env, ctx) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 })
    if (url.protocol === 'http:' && url.hostname.endsWith('.workers.dev')) {
      url.protocol = 'https:'
      return Response.redirect(url.href, 308)
    }
    if (Number(request.headers.get('content-length')) > 16384) return new Response(null, { status: 413 })
    // One coordinator for the Personal app keeps room codes and player membership unique.
    return ctx.exports.Rooms.getByName('private').fetch(request)
  },
} satisfies ExportedHandler<Env>

export class Rooms extends DurableObject<Env> {
  private game!: Game
  private api?: ReturnType<typeof createApi>

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.blockConcurrencyWhile(async () => {
      this.game = new Game(await ctx.storage.get<GameState>('active'))
    })
  }

  async fetch(request: Request) {
    const { SPOTIFY_CLIENT_ID, BETTER_AUTH_SECRET } = this.env
    if (!SPOTIFY_CLIENT_ID || !BETTER_AUTH_SECRET) return new Response('Missing Worker configuration', { status: 503 })
    this.api ??= createApi(this.game, {
      origin: new URL(request.url).origin,
      clientId: SPOTIFY_CLIENT_ID,
      secret: BETTER_AUTH_SECRET,
      save: () => this.save(),
    })
    this.game.sweep()
    return this.api(request)
  }

  // Persist actions immediately. Batch presence updates instead of writing on every poll.
  private async save() {
    const state = this.game.snapshot()
    const storage = this.ctx.storage
    if (!state) {
      await storage.delete('active')
      return
    }
    await storage.put('active', state)
    if (await storage.getAlarm() === null) await storage.setAlarm(Date.now() + 15000)
  }

  async alarm() {
    this.game.sweep()
    await this.save()
  }
}
