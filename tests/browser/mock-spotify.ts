// Test entry point only. Exercise the real Better Auth callback, cookies and server routes.
process.env.SPOTIFY_CLIENT_ID = 'local-test'
process.env.PORT = '4317'
process.env.LAN_URL = ''

globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (url.href === 'https://accounts.spotify.com/api/token') {
    const body = new URLSearchParams(await request.text())
    if (!body.has('code_verifier') || body.get('client_id') !== 'local-test') throw Error('Expected PKCE')
    return Response.json({ access_token: body.get('code'), token_type: 'Bearer', expires_in: 3600 })
  }
  const id = request.headers.get('authorization')?.split(' ')[1]
  if (url.pathname === '/v1/me') {
    return Response.json({ id, account_id: id, display_name: id, images: [] })
  }
  if (url.pathname === '/v1/me/tracks' && id) {
    return Response.json({ items: ['Night Drive', 'Sidewalk Shuffle'].map((name, i) => ({
      track: { id: 'song' + i, name, duration_ms: 30000, artists: [{ name: 'Test band' }] },
    })) })
  }
  throw Error('Unexpected request to ' + url.origin + url.pathname)
}, { preconnect: fetch.preconnect })
await import('../../src/server/index')
export {}
