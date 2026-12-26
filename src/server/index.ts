import home from '../client/index.html'
import { Game, GameError } from './game'
import { createAuth, savedTracks } from './spotify'
import type { Action } from '../shared'
import { networkInterfaces } from 'node:os'

const game = new Game()
setInterval(() => game.sweep(), 3000).unref()

const clientId = process.env.SPOTIFY_CLIENT_ID
const lan = process.env.LAN_URL && new URL(process.env.LAN_URL)
const local = new URL('http://127.0.0.1:' + (process.env.PORT || 3000))
const hasLan = lan && Object.values(networkInterfaces()).flat().some(i => i?.address === lan.hostname)
const inviteOrigin = hasLan && lan ? lan.origin : local.origin

function serve(url: URL) {
  const auth = createAuth(url.origin, clientId || 'unconfigured')

  async function handleGame(req: Request) {
    const { headers } = req
    const session = await auth.api.getSession({ headers })
    const user = session && { id: session.user.email, name: session.user.name }
    const reply = (error?: string) => Response.json({
      name: user?.name, room: user && game.view(user.id), now: Date.now(), inviteOrigin, error,
    }, { headers: { 'cache-control': 'no-store' } })

    if (req.method === 'GET') return reply()
    if (req.method !== 'POST' || headers.get('origin') !== url.origin) {
      return new Response(null, { status: 403 })
    }
    if (!user) return reply('Connect Spotify to play.')
    const cookies: string[] = []
    const action = await req.json().catch(() => null) as Action | null
    if (!action?.type) return reply('Invalid action.')
    try {
      await game.act(user, action, async () => {
        const token = await auth.api.getAccessToken({
          headers, body: { useAccountCookie: true }, returnHeaders: true,
        }).catch(() => null)
        if (!token?.response.accessToken) throw new GameError('Reconnect Spotify to start a round.')
        for (const cookie of token.headers.getSetCookie()) cookies.push(cookie)
        return savedTracks(token.response.accessToken)
      })
      const response = reply()
      for (const cookie of cookies) response.headers.append('set-cookie', cookie)
      return response
    } catch (e) {
      if (!(e instanceof GameError)) console.error(e)
      return reply(e instanceof GameError ? e.message : 'Something went wrong. Try again.')
    }
  }

  return Bun.serve({
    hostname: url.hostname,
    port: Number(url.port),
    tls: url.protocol === 'https:' ? {
      cert: Bun.file('.local/lan.pem'), key: Bun.file('.local/lan-key.pem'),
    } : undefined,
    development: false,
    maxRequestBodySize: 16384,
    routes: {
      '/': home,
      '/api/game': handleGame,
      '/api/auth/sign-in/social': req => clientId ? auth.handler(req)
        : Response.json({ message: 'Set SPOTIFY_CLIENT_ID in .env to connect.' }, { status: 503 }),
      '/api/auth/callback/spotify': req => auth.handler(req),
      '/api/auth/sign-out': req => auth.handler(req),
      '/api/auth/error': () => Response.redirect(url.origin + '/?error=spotify'),
    },
    fetch: () => new Response('Not found', { status: 404 }),
  })
}

console.log('Music Imposter', serve(local).url.href)
if (lan && hasLan) console.log('Invite friends', serve(lan).url.href)
else if (lan) console.warn('LAN_URL does not match this network. Using loopback only.')
