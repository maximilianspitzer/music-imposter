import { Game, GameError } from './game'
import { createAuth } from './spotify'
import { pickSongs } from './catalog'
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

  async function spotifyToken(headers: Headers, target: Headers) {
    const token = await auth.api.getAccessToken({
      headers, body: { useAccountCookie: true }, returnHeaders: true,
    }).catch(() => null)
    if (!token?.response.accessToken) throw new GameError('Reconnect Spotify to play.')
    for (const cookie of token.headers.getSetCookie()) target.append('set-cookie', cookie)
    return token.response.accessToken
  }

  // The Web Playback SDK runs in the player's own browser. Never expose a
  // refresh token or put a Spotify credential in the room snapshot.
  async function handleToken(req: Request) {
    if (req.method !== 'POST' || req.headers.get('origin') !== origin) return new Response(null, { status: 403 })
    const headers = new Headers({ 'cache-control': 'no-store' })
    if (!await auth.api.getSession({ headers: req.headers })) return new Response(null, { status: 401, headers })
    const accessToken = await spotifyToken(req.headers, headers).catch(() => null)
    return accessToken ? Response.json({ accessToken }, { headers }) : new Response(null, { status: 401, headers })
  }

  async function handleGame(req: Request) {
    const { headers } = req
    const session = await auth.api.getSession({ headers })
    const user = session && { id: session.user.email, name: session.user.name }
    const responseHeaders = new Headers({ 'cache-control': 'no-store' })
    const reply = (error?: string) => Response.json({
      name: user?.name, room: user && game.view(user.id), now: Date.now(), inviteOrigin, error,
    }, { headers: responseHeaders })

    if (req.method === 'GET') return reply()
    if (req.method !== 'POST' || headers.get('origin') !== origin) {
      return new Response(null, { status: 403 })
    }
    if (!user) return reply('Connect Spotify to play.')
    const action = await req.json().catch(() => null) as Action | null
    if (!action?.type) return reply('Invalid action.')
    try {
      await game.act(user, action, async (source, recent, full) => {
        return pickSongs(await spotifyToken(headers, responseHeaders), source, recent, full)
      })
      if (action.type === 'audioTrace') return new Response(null, { status: 204 })
      const response = reply()
      await options.save?.()
      return response
    } catch (e) {
      if (!(e instanceof GameError)) console.error('Game action failed')
      return reply(e instanceof GameError ? e.message : 'Something went wrong. Try again.')
    }
  }

  return (req: Request) => {
    switch (new URL(req.url).pathname) {
      case '/api/spotify/token':
        return handleToken(req)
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
