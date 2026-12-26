import home from '../client/index.html'
import { Game } from './game'
import { createApi } from './api'
import { networkInterfaces } from 'node:os'

const game = new Game()
setInterval(() => game.sweep(), 3000).unref()

const clientId = process.env.SPOTIFY_CLIENT_ID
const lan = process.env.LAN_URL && new URL(process.env.LAN_URL)
const local = new URL('http://127.0.0.1:' + (process.env.PORT || 3000))
const hasLan = lan && Object.values(networkInterfaces()).flat().some(i => i?.address === lan.hostname)
const inviteOrigin = hasLan && lan ? lan.origin : local.origin

function serve(url: URL) {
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
      '/api/*': createApi(game, { origin: url.origin, clientId, inviteOrigin }),
    },
    fetch: () => new Response('Not found', { status: 404 }),
  })
}

console.log('Music Imposter', serve(local).url.href)
if (lan && hasLan) console.log('Invite friends', serve(lan).url.href)
else if (lan) console.warn('LAN_URL does not match this network. Using loopback only.')
