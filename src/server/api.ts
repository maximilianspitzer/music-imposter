import { Game, GameError } from './game'
import { createAuth, savedTracks } from './spotify'
import type { Action } from '../shared'

type ApiOptions = {
  origin: string
  clientId?: string
  secret?: string
  inviteOrigin?: string
  save?: () => Promise<void>
}

export function createApi(game: Game, options: ApiOptions) {
  const { origin, clientId, inviteOrigin = origin } = options
  const auth = createAuth(origin, clientId || 'unconfigured', options.secret)

  async function handleGame(req: Request) {
    const { headers } = req
    const session = await auth.api.getSession({ headers })
    const user = session && { id: session.user.email, name: session.user.name }
    const reply = (error?: string) => Response.json({
      name: user?.name, room: user && game.view(user.id), now: Date.now(), inviteOrigin, error,
    }, { headers: { 'cache-control': 'no-store' } })

    if (req.method === 'GET') return reply()
    if (req.method !== 'POST' || headers.get('origin') !== origin) {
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
      await options.save?.()
      for (const cookie of cookies) response.headers.append('set-cookie', cookie)
      return response
    } catch (e) {
      if (!(e instanceof GameError)) console.error(e)
      return reply(e instanceof GameError ? e.message : 'Something went wrong. Try again.')
    }
  }

  return (req: Request) => {
    switch (new URL(req.url).pathname) {
      case '/api/game':
        return handleGame(req)
      case '/api/auth/sign-in/social':
        if (!clientId) return Response.json({ message: 'Set SPOTIFY_CLIENT_ID in .env to connect.' }, { status: 503 })
        return auth.handler(req)
      case '/api/auth/callback/spotify':
      case '/api/auth/sign-out':
        return auth.handler(req)
      case '/api/auth/error':
        return Response.redirect(origin + '/?error=spotify')
      default:
        return new Response('Not found', { status: 404 })
    }
  }
}
