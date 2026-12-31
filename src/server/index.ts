import home from '../client/index.html'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { Game } from './game'
import { createApi } from './api'
import { BroadcastManager } from './broadcast'
import { createCoordinator } from './coordinator'
import { createLibrespotDaemons } from './librespot'
import { createMockDaemons } from './mock-broadcast'
import { createAudioHandlers, handleAudioUpgrade, type AudioData } from './audio'
import { lanAddresses } from './origin'

const game = new Game()
const rootDir = process.env.BROADCASTER_DIR || '.broadcast'
const localBin = resolve(rootDir, 'bin', 'go-librespot')
const bin = process.env.LIBRESPOT_BIN || (existsSync(localBin) ? localBin : 'go-librespot')
const daemons = process.env.BROADCASTER_DRIVER === 'mock'
  ? createMockDaemons()
  : createLibrespotDaemons({
      bin,
      rootDir,
      portBase: Number(process.env.BROADCASTER_PORT_BASE) || 3678,
    })

const broadcast = new BroadcastManager(daemons, (playerId, code, number) => game.roleFor(playerId, code, number))
broadcast.start()
const coordinator = createCoordinator(game, broadcast)
broadcast.setErrorHandler(info => {
  game.failBroadcast(info.code, info.number, 'Spotify playback failed. Try again.')
  void coordinator.sync()
})

setInterval(() => {
  game.sweep()
  void coordinator.sync()
}, 100).unref()

function shutdown() {
  broadcast.close()
  void coordinator.stop().finally(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

const port = Number(process.env.PORT) || 3000
const host = process.env.HOST || '0.0.0.0'
const publicUrl = process.env.PUBLIC_URL || undefined
const api = createApi(game, {
  publicUrl,
  manager: broadcast,
  sync: () => coordinator.sync(),
})

const server = Bun.serve<AudioData>({
  hostname: host,
  port,
  development: false,
  maxRequestBodySize: 16384,
  websocket: createAudioHandlers(broadcast),
  routes: {
    '/': home,
    '/pair': home,
    '/api/audio': (req: Request, srv: Bun.Server<AudioData>) => handleAudioUpgrade(req, srv, broadcast),
    '/api/*': api,
  },
  fetch: () => new Response('Not found', { status: 404 }),
})

const localUrl = `http://127.0.0.1:${port}/`
const lan = host === '127.0.0.1' || host === 'localhost' ? [] : lanAddresses()
const firstLan = lan[0] ? `http://${lan[0].address}:${port}` : undefined
const inviteBase = publicUrl?.replace(/\/+$/, '') || firstLan || `http://127.0.0.1:${port}`
console.log('Music Imposter', localUrl)
for (const { name, address } of lan) console.log(`Invite friends (${name})`, `http://${address}:${port}/`)
if (publicUrl) console.log('Public URL', publicUrl)
console.log('Pair Spotify broadcasters at', inviteBase + '/pair')
console.log('Listening on', server.hostname + ':' + server.port)
