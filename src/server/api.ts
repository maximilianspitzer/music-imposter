import { randomBytes } from 'node:crypto'
import { Game, GameError } from './game'
import { pickSongs } from './catalog'
import { COOKIE_NAME, readCookie } from './identity'
import { publicOrigin, sameOrigin } from './origin'
import type { BroadcastManager } from './broadcast'
import type { Action } from '../shared'

type ApiOptions = {
  publicUrl?: string
  manager: BroadcastManager
  sync?: () => Promise<void>
}

function playerId(value: string | undefined) {
  return value && /^[a-f0-9]{32}$/.test(value) ? value : undefined
}

function cleanName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const name = value.trim().replace(/\s+/g, ' ').slice(0, 40)
  return name || undefined
}

export function createApi(game: Game, options: ApiOptions) {
  const { publicUrl, manager, sync } = options
  const names = new Map<string, string>()

  function cookie(id: string, req: Request) {
    const forwarded = req.headers.get('x-forwarded-proto')?.startsWith('https')
    const secure = forwarded || new URL(req.url).protocol === 'https:'
    return `${COOKIE_NAME}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure ? '; Secure' : ''}`
  }

  async function handleGame(req: Request) {
    const headers = new Headers({ 'cache-control': 'no-store' })
    let id = playerId(readCookie(req.headers.get('cookie'), COOKIE_NAME))
    if (!id) {
      id = randomBytes(16).toString('hex')
      headers.append('set-cookie', cookie(id, req))
    }
    const identity = { id, name: names.get(id) }
    const inviteOrigin = publicOrigin(req, publicUrl)
    const reply = (error?: string) => Response.json({
      name: identity.name,
      room: identity.name ? game.view(identity.id) : undefined,
      now: Date.now(),
      inviteOrigin,
      error,
    }, { headers })

    if (req.method === 'GET') return reply()
    if (req.method !== 'POST' || !sameOrigin(req)) {
      return new Response(null, { status: 403 })
    }

    const action = await req.json().catch(() => null) as Action | null
    if (!action?.type) return reply('Invalid action.')
    if ('name' in action) {
      const name = cleanName(action.name)
      if (name) {
        identity.name = name
        names.set(identity.id, name)
      }
    }
    if ((action.type === 'create' || action.type === 'join' || action.type === 'test') && !identity.name) {
      return reply('Enter your name.')
    }

    try {
      if (action.type === 'start' || action.type === 'test') {
        await sync?.()
        if (manager.busy()) throw new GameError('Another round is playing right now. Try again when it ends.')
        const ready = await manager.ready(action.type === 'test' ? ['host'] : undefined)
        if (!ready.ok) throw new GameError(ready.message + ' Open /pair on this server.')
      }
      await game.act({ id: identity.id, name: identity.name ?? '' }, action, async (source, recent, full) => {
        return pickSongs(manager, source, recent, full)
      })
      await sync?.()
      return reply()
    } catch (error) {
      if (!(error instanceof GameError)) console.error('Game action failed', error)
      return reply(error instanceof GameError ? error.message : 'Something went wrong. Try again.')
    }
  }

  return (req: Request) => {
    switch (new URL(req.url).pathname) {
      case '/api/game':
        return handleGame(req)
      case '/api/broadcasters':
        return manager.status().then(broadcasters => Response.json(
          { broadcasters },
          { headers: { 'cache-control': 'no-store' } },
        ))
      default:
        return new Response('Not found', { status: 404 })
    }
  }
}
